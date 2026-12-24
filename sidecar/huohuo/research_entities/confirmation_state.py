"""Project the current receipts onto an immutable list, without granting any new authority."""
import json

from ..contracts import Invalid
from .security_identity import binding_version
from .security_search import cached_name


def candidate_invalid(eid, binding, now):
    if binding.get('usable_for_confirmation') is False:
        return True
    expires = binding.get('expires_at')
    if expires is not None and expires <= now:
        return True
    if not binding.get('identity_version'):
        return False  # A legacy snapshot can only live until its original deadline.
    identity = eid.replace('CO:CN:A:', 'SEC:CN:A:')
    if binding_version({**binding, 'entity_id':identity}) != binding['identity_version']:
        return True
    ids = binding.get('identifiers', {})
    code = ids.get('security_code') or ids.get('fund_code')
    latest = cached_name(code, now=now, entity_id=identity, include_conflicts=True) if code else None
    return bool(latest and (latest.get('usable_for_confirmation') is False or
                            latest['identity_version'] != binding['identity_version']))


def selected_collections(snapshot):
    """Expose one portfolio status only after a choice, including after reselection."""
    for subject in snapshot.get('discussion_subjects', ()):
        statuses = subject.pop('_candidate_collections', {})
        receipt = subject.get('confirmation')
        if receipt and receipt['entity_id'] in statuses:
            subject['collection_status'] = statuses[receipt['entity_id']]
    return snapshot


def project(db, snapshot, principal, session, now, reuse):
    """Read the whole current list inside the same transaction as the answer."""
    sid = snapshot['snapshot_id']
    subjects = snapshot.get('discussion_subjects', snapshot['mentions'])
    mentions = {m['mention_id']:m for m in snapshot['mentions']}
    original = {}
    for subject in subjects:
        gid = subject.get('subject_id') or subject['mention_id']
        if subject.get('confirmation'):
            original[gid] = subject.pop('confirmation')
    for mention in mentions.values():
        mention.pop('confirmation', None)
    for eid, binding in snapshot.get('entity_details', {}).items():
        if candidate_invalid(eid, binding, now):
            binding['usable_for_confirmation'] = False
    active, previous = [], {}
    for row in db.entities.session_state(principal, session, sid, now):
        if row['snapshot_id'] == sid:
            previous[row['mention_id']] = 'stale' if row['expires_at'] <= now else 'superseded'
        if row['active'] and row['expires_at'] > now:
            receipt = json.loads(row['payload'])
            if candidate_invalid(receipt['entity_id'], receipt, now):
                if row['snapshot_id'] == sid:
                    previous[row['mention_id']] = 'stale'
                continue
            active.append(receipt)
    reuse(snapshot, active)
    for subject in subjects:
        gid = subject.get('subject_id') or subject['mention_id']
        mids = subject.get('mention_ids', [gid])
        # A confirmed conflict or two previously ambiguous mentions may point
        # to the same saved answer. The original subject IDs are authoritative.
        own = next((r for r in active if r['snapshot_id'] == sid
                    and (r.get('subject_id') == gid or set(r.get('mention_ids', ())) & set(mids))
                    and r['entity_id'] in {c['entity_id'] for c in subject['candidates']}), None)
        if own and not candidate_invalid(own['entity_id'], snapshot.get('entity_details', {}).get(own['entity_id'], {}), now):
            subject['confirmation'] = own
            for mid in mids:
                mentions[mid]['confirmation'] = own
        if subject.get('confirmation'):
            subject['selection_version'] = subject['confirmation']['confirmation_id']
            continue
        old = original.get(gid)
        reason = previous.get(gid)
        if old:
            reason = 'stale' if old['expires_at'] <= now else 'superseded'
        if reason == 'superseded' and len(subjects) == 1:
            raise Invalid('此快照中的确认已被改选取代，请重新解析')
        if reason == 'stale':
            # The old receipt has lapsed. An independently refreshed listing
            # can still be selected by a new explicit answer.
            subject['lookup_status'] = 'stale'
        if reason == 'superseded' or (subject['candidates'] and all(
                snapshot.get('entity_details', {}).get(c['entity_id'], {}).get('usable_for_confirmation') is False
                for c in subject['candidates'])):
            subject.update(lookup_status='stale', recheck_reason=reason or 'stale')
    snapshot['requires_confirmation'] = any(not s.get('confirmation') for s in subjects) or (
        not subjects and not snapshot.get('collection_context'))
    if not snapshot['requires_confirmation']:
        snapshot['status'] = snapshot.get('inferred_scope_status', snapshot['status'])
    return selected_collections(snapshot)


def answer_view(snapshot):
    confirmations, unresolved, states = {}, [], []
    for subject in snapshot.get('discussion_subjects', snapshot['mentions']):
        gid = subject.get('subject_id') or subject['mention_id']
        item = {'subject_id':gid, 'raw_text':subject['raw_text']}
        if 'collection_status' in subject:
            item['collection_status'] = subject['collection_status']
        receipt = subject.get('confirmation')
        if receipt:
            confirmations[receipt['confirmation_id']] = receipt
            item.update(status='confirmed', confirmation_id=receipt['confirmation_id'])
        else:
            reason = subject.get('lookup_status')
            if reason not in ('stale','unavailable','empty'):
                reason = 'unconfirmed' if subject['candidates'] else 'unresolved'
            item.update(status=reason)
            unresolved.append({'raw_text':subject['raw_text'], 'subject_id':gid, 'reason':reason})
        states.append(item)
    return {'confirmations':list(confirmations.values()), 'unresolved':unresolved,
            'subject_states':states, 'mandate_created':False,
            'guidance':'只使用仍有效的确认。过期项需要重新查询，确认不修改持仓或创建委托。'}
