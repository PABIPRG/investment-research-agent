"""需要用户介入的持久事项，复用通知 outbox；不产生研究结论或模型调用。"""
import hashlib
import json
import uuid
import re
from ..contracts import Invalid, canonical
from ..execution import Missing, Conflict
from .configuration import CHANNELS
from .presentation import execution_conclusion, name_for, text

SESSION_EMAIL_WAIT = 5 * 60


class Attention:
    def __init__(self, notifications):
        self.n = notifications
        self.core, self.store = notifications.core, notifications.store

    def upsert(self, principal, key, token, kind, title, body, **source):
        db, now = self.store.repositories, self.core.repo.clock()
        old = db.attention.for_source(principal, key)
        if old and (old['status'] == 'pending' or old['source_token'] == token):
            if old['status'] == 'pending':
                db.attention.refresh(
                    title=title,
                    body=body,
                    execution_id=source.get('execution_id'),
                    source_token=token,
                    source_checked_at=now,
                    updated_at=now,
                    identifier=old['id'],
                )
            return old['id']
        ident = 'ATN_' + uuid.uuid4().hex
        fields = dict(id=ident, principal=principal, source_key=key, source_token=token,
                      source_kind='session' if source.get('session_id') else 'mandate', kind=kind,
                      title=text(title, 80), body=text(body, 240), status='pending',
                      source_checked_at=now, created_at=now, updated_at=now, **source)
        db.attention.create(**fields)
        return ident

    def sync_mandates(self):
        db, now = self.store.repositories, self.core.repo.clock()
        active = set()
        for m in db.attention.active_mandates():
            if m['status'] not in {'tracking', 'pending_requirements'}:
                continue
            revision = self.store.get_revision(m['mandate_id'], m['current_revision'])
            if revision.scope.get('kind') == 'strategy_validation':
                continue
            source = dict(mandate_id=m['mandate_id'], revision=m['current_revision'], generation=m['generation'])
            key = f'mandate:{m["mandate_id"]}:{m["current_revision"]}:{m["generation"]}'
            name = name_for(revision)
            if m['status'] == 'pending_requirements':
                active.add(self.upsert(m['principal_id'], key, key, 'requirements', f'{name}：还需要你补充一点信息',
                                      '研究范围还没有确认完整，补充后火火才能继续。', **source))
                continue
            e = db.attention.latest_execution(m['mandate_id'], m['current_revision'], m['generation'])
            if e and e['status'] in {'failed', 'interrupted'}:
                from ..research_partner.failure_handling import project
                conclusion = execution_conclusion(self.store, e['id'])
                if conclusion is None or revision.scope.get('operation') != 'market_brief':
                    handling = project(self.core, m['mandate_id'])
                    if handling:
                        detail = handling['reason'] + '。' + handling['impact'] + handling['next_step']
                        if conclusion:
                            conclusion = {**conclusion, 'body': conclusion['body'] + '\n' + detail}
                        else:
                            conclusion = {'title': f'{name}的研究没能完成', 'body': detail}
                if conclusion is None:
                    conclusion = {'title': f'{name}的研究没能完成',
                                  'body': '这次研究没有完成，需要你查看原因，再决定是否重试或调整约定。'}
                active.add(self.upsert(m['principal_id'], key, e['id'], 'research_failed',
                                      conclusion['title'], conclusion['body'], execution_id=e['id'], **source))
        for row in db.attention.unresolved_mandates():
            if row['id'] not in active:
                db.attention.resolve(now, row['id'])

    def sync_sessions(self, principal, items, observed):
        if (not isinstance(items, list) or len(items) > 1000 or not isinstance(observed, list)
                or len(observed) > 1000 or any(not isinstance(s, str) or not 1 <= len(s) <= 200 for s in observed)):
            raise Invalid('待交互来源无效')
        with self.store.transaction():
            active = set()
            for row in items:
                if (not isinstance(row, dict) or set(row) != {'session_id','interaction_id','kind','title','body'}
                        or row['session_id'] not in observed or row['kind'] not in {'question','approval','plan-review'}
                        or any(not isinstance(row[k], str) or not 1 <= len(row[k]) <= 1000 for k in row)):
                    raise Invalid('待交互记录无效')
                key = f'session:{row["session_id"]}:{row["interaction_id"]}'
                active.add(self.upsert(principal, key, row['interaction_id'], row['kind'], row['title'], row['body'],
                                       session_id=row['session_id'], interaction_id=row['interaction_id']))
            for row in self.store.repositories.attention.unresolved_sessions(principal):
                if row['session_id'] in observed and row['id'] not in active:
                    now = self.core.repo.clock()
                    self.store.repositories.attention.resolve(now, row['id'])
                    self.store.repositories.notifications.cancel_attention(now, row['id'])
        return {'ok': True}

    def list(self, principal):
        rows = self.store.repositories.attention.pending(principal)
        deliveries=lambda ident:[dict(q) for q in self.store.repositories.attention.deliveries(ident, principal)]
        return {'items': [dict(r)|{'source_available':self.live(r),'deliveries':deliveries(r['id'])} for r in rows],
                'complete':all(self.live(r) for r in rows)}

    def respond(self, principal, ident, action, request_key=None):
        if not isinstance(ident,str) or not re.fullmatch(r'ATN_[a-f0-9]{32}',ident) or not isinstance(action,str) or action not in {'view', 'snooze', 'ignore'}:
            raise Invalid('提醒操作无效')
        with self.store.transaction():
            self.sync_mandates()
            db, now = self.store.repositories, self.core.repo.clock()
            fingerprint = hashlib.sha256(canonical([ident, action]).encode()).hexdigest()
            old = db.attention.response(principal, request_key) if request_key else None
            if old:
                if old['fingerprint'] != fingerprint: raise Conflict('提醒操作标识已用于其他操作')
                return json.loads(old['receipt'])
            row = db.attention.owned(ident, principal)
            if not row: raise Missing('待处理事项不存在')
            if action=='ignore' and row['source_kind']=='session':
                raise Invalid('请回到原对话回答或取消；忽略提醒不能代替原生确认')
            if row['status'] == 'pending':
                db.attention.respond(
                    now, now + 3600 if action == 'snooze' else row['snooze_until'],
                    'ignored' if action == 'ignore' else 'pending', now, ident,
                )
                if action in {'snooze','ignore'}:
                    db.notifications.cancel_attention(now, ident)
            result = dict(db.attention.find(ident))
            if request_key:
                db.attention.save_response(principal, request_key, fingerprint, canonical(result))
            return result

    def live(self, row):
        if not row or row['status'] != 'pending': return False
        now = self.core.repo.clock()
        return not (row['source_kind'] == 'session' and now - row['source_checked_at'] > 30)

    def session_email_batch(self, queue, session_id, now):
        # 静默时段已按当前设置核对。首次等待的事项随最早一项合并，重试仍须等到退避期满。
        rows = self.store.repositories.notifications.session_email_candidates(
            queue['principal'], session_id, queue['config_revision'], now,
        )
        return [row for row in rows if self.live(row) and not row['snooze_until']]

    def enqueue(self):
        db, now = self.store.repositories, self.core.repo.clock()
        for r in db.attention.due():
            if not self.live(r): continue
            if r['snooze_until'] and r['snooze_until'] > now: continue
            if r['snooze_until']:
                db.attention.wake(r['id'])
                r = db.attention.find(r['id'])
            cfg = self.n.config(r['principal'])
            if not cfg['enabled']: continue
            key = f'attention:{r["id"]}:{r["round"]}'
            for channel in cfg['channels']:
                if channel not in CHANNELS: continue
                # unknown 和在途属于同一事实，稍后提醒或渠道变更也不能把它们当作失败重发。
                if db.notifications.attention_queued(r['id'], channel): continue
                eligible = now
                if channel == 'email' and r['source_kind'] == 'session':
                    eligible = max(now, r['created_at'] + SESSION_EMAIL_WAIT)
                db.notifications.enqueue_attention(
                    decision_id=key,
                    principal=r['principal'],
                    source_id=r['id'],
                    mandate_id=r['mandate_id'] or '',
                    revision=r['revision'] or 0,
                    generation=r['generation'] or 0,
                    channel=channel,
                    eligible_at=eligible,
                    expires_at=now + 315360000,
                    updated_at=now,
                    created_at=now,
                    config_revision=self.n.channel_revision(r['principal'], channel),
                    attention_id=r['id'],
                    title=r['title'],
                    body=r['body'],
                )
                db.notifications.requeue_attention(self.n.channel_revision(r['principal'],channel), now, key, channel)
