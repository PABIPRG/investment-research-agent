"""实体确认由原生问答桥写入；身份和期限由程序持有，不接受模型声明已确认。"""
import json
import uuid
from .resolution import resolve, directory as default_directory, stock_list_mentions
from .stock_list import security_query
from .extractor import private_fragment
from ..contracts import Invalid, canonical, text, scope
from .confirmation_state import answer_view, candidate_invalid, project, selected_collections
from ..execution import digest
from ..index_quotes import BY_ENTITY

TTL=3600


class EntityConfirmation:
    def __init__(self,repo,directory=default_directory,*,collection_provider=None):
        self.repo,self.directory=repo,directory
        self.collection_provider=collection_provider
    def context(self,principal,session):
        text(principal,'principal',200);text(session,'session',200)
    def current(self,principal,session):
        self.context(principal,session)
        with self.repo.session() as db:
            now = self.repo.clock()
            rows = db.entities.current(principal, session, now)
            receipts = (json.loads(row['payload']) for row in rows)
            return [item for item in receipts if not candidate_invalid(item['entity_id'],item,now)]
    def _reuse_confirmations(self,result,prior):
        subjects=result.get('discussion_subjects',result['mentions'])
        for subject in subjects:
            if subject.get('merge_reason')=='name_code_conflict':continue
            primary=subject.get('primary_entity_id') or subject.get('resolved_entity_id')
            mids=subject.get('mention_ids',[subject.get('mention_id')])
            members=[m for m in result['mentions'] if m['mention_id'] in mids]
            # 先验证标准身份；名称/代码仅用于无歧义上下文，不扩大公司回执的操作权限。
            matches=[c for c in prior if (c['entity_id']==primary if primary else
                any(c['entity_id'] in m['candidate_entity_ids'] and c['mention']==m['raw_text'] for m in members))]
            identities={c['entity_id'] for c in matches}
            if len(identities)==1:
                receipt=max(matches,key=lambda c:c['expires_at'])
                index = BY_ENTITY.get(receipt['entity_id'])
                if index and (not index.confirmed_by(receipt) or 'market_quote' not in receipt.get('operations', [])):
                    continue
                binding=result.get('entity_details',{}).get(receipt['entity_id'],{})
                if (binding.get('identity_version') and receipt.get('identity_version') and
                    binding['identity_version']!=receipt['identity_version']):continue
                if binding.get('usable_for_confirmation') is False:continue
                subject['confirmation']=receipt
                for m in members:m['confirmation']=receipt
        result['requires_confirmation']=any(not s.get('confirmation') for s in subjects) or (
            not subjects and not result.get('collection_context'))
    def resolve(self,principal,session,query,mention_texts=None):
        self.context(principal,session)
        text(query,'query',2000)
        if mention_texts is not None:
            if not isinstance(mention_texts,list) or len(mention_texts)>12:raise Invalid('提及列表无效')
            for mention in mention_texts:
                if text(mention,'mention',100) not in query:raise Invalid('提及必须来自用户原文')
        # 只从用户原句补全明确的名单。候选和确认仍分别由目录、原生回答提供。
        original=query
        query=security_query(original)
        if mention_texts:
            mention_texts=[m for m in mention_texts if m in query and not private_fragment(query,query.index(m))]
        names=stock_list_mentions(query)
        if names and (set(mention_texts or ()).issubset(names) or mention_texts==[query]):
            mention_texts=names
        prior=self.current(principal,session)
        gateway=getattr(self,'directory_gateway',None)
        if self.directory is default_directory:
            catalog=self.directory(original,mention_texts,gateway=gateway,principal=principal)
        else:
            catalog=self.directory()
        if names and mention_texts == names:
            query=security_query(original,catalog['rows'])
            names = mention_texts = stock_list_mentions(query,catalog['rows'])
        from .instrument_discovery import compose
        catalog=compose(self.repo,principal,session,query,catalog,ttl=TTL)
        provider=self.collection_provider(principal) if self.collection_provider else None
        result=resolve(query,catalog,prior,mention_texts,collection_provider=provider)
        if names and mention_texts==names:result['explicit_stock_list']=True
        self._reuse_confirmations(result,prior)
        result['inferred_scope_status']=result['status']
        if result['requires_confirmation']:result['status']='pending_clarification'
        sid=str(uuid.uuid4());version=digest(result);expires=self.repo.clock()+TTL
        if result.get('identity_schema_version')!='2':expires=min(expires,result.get('source_expires_at') or expires)
        result.update(snapshot_id=sid,version=version,expires_at=expires)
        with self.repo.session(True) as db:db.entities.save_snapshot(
            sid, principal, session, version, canonical(result), expires,
        )
        return selected_collections(result)
    def _snapshot(self,db,principal,session,sid,version,now,*,explain_setup=False):
        self.context(principal,session)
        row=db.entities.snapshot(sid, principal, session)
        if not row or row['version']!=version or row['expires_at']<=now:
            raise Invalid('候选已过期或不属于当前对话，请重新查询')
        result=json.loads(row['payload'])
        if result['provider_status']!='ok' and not any(
                d.get('usable_for_confirmation') for d in result.get('entity_details',{}).values()):
            # A read can explain why a single lookup was blocked. Never let
            # that exception admit a stale candidate or apply to a write.
            setup_only = explain_setup and any(
                s.get('directory_issues') and s.get('lookup_status') == 'unavailable'
                for s in result.get('discussion_subjects', ()))
            if result.get('candidates') or not (result.get('explicit_stock_list') or setup_only):
                raise Invalid('目录不可用，不能确认过期候选，请重试')
        return project(db,result,principal,session,now,self._reuse_confirmations)

    def snapshot(self,principal,session,sid,version):
        with self.repo.session() as db:
            return self._snapshot(db,principal,session,sid,version,self.repo.clock(),explain_setup=True)

    def confirm(self,principal,session,sid,version,choices,source_call,*,expected_versions=None):
        text(source_call,'native answer call',200)
        if not isinstance(choices,dict) or not choices:raise Invalid('尚未选择对象')
        if expected_versions is None:expected_versions={}
        if not isinstance(expected_versions,dict) or set(expected_versions)-choices.keys():
            raise Invalid('选择版本与提交对象不符')
        fingerprint=digest({'choices':choices,'expected_versions':expected_versions})
        with self.repo.session(True) as db:
            now=self.repo.clock()
            snapshot=self._snapshot(db,principal,session,sid,version,now)
            answered=db.entities.answer(sid, source_call)
            if answered:
                if answered['fingerprint']!=fingerprint:
                    raise Invalid('同一确认请求不能变更选择')
                return answer_view(snapshot)
            mentions={m['mention_id']:m for m in snapshot['mentions']}
            grouped=snapshot.get('confirmation_protocol')=='discussion_subjects_v1'
            subjects={s['subject_id']:s for s in snapshot['discussion_subjects']} if grouped else {
                mid:{'subject_id':mid,'mention_ids':[mid],'candidates':m['candidates']} for mid,m in mentions.items()}
            member_groups={mid:s['subject_id'] for s in subjects.values() for mid in s['mention_ids']}
            normalized={}
            for key,eid in choices.items():
                gid=key if key in subjects else member_groups.get(key)
                candidate=next((c for c in subjects.get(gid,{}).get('candidates',[]) if c['entity_id']==eid),None)
                if not candidate:raise Invalid('选择不属于候选版本')
                if gid in normalized and normalized[gid]!=eid:
                    raise Invalid('同一讨论对象不能选择不同身份')
                selected=subjects[gid].get('confirmation')
                expected=expected_versions.get(key)
                if expected is not None and (not selected or expected!=selected['confirmation_id']):
                    raise Invalid('选择已更新，请核对最新名单')
                if selected and selected['entity_id']!=eid and expected!=selected['confirmation_id']:
                    raise Invalid('改选需要当前选择版本')
                normalized[gid]=eid
            # Check membership and versions for the entire request before
            # accepting any individually valid answers.
            for gid,eid in list(normalized.items()):
                binding=snapshot.get('entity_details',{}).get(eid,{})
                if subjects[gid].get('recheck_reason') or binding.get('usable_for_confirmation') is False:
                    normalized.pop(gid)
            # Even when all choices expire during the round trip, return a
            # status for every list item. No new receipt will be created.
            if not normalized and not (snapshot.get('explicit_stock_list') and len(subjects)>1):
                raise Invalid('所选候选来源不可用或已过期，请重新查询')
            # 两个原先有歧义的组若被用户明确选为同一标准实体，也只保存一份回执。
            if grouped:
                by_entity={};coalesced={}
                for gid,eid in normalized.items():
                    if eid in by_entity:
                        target=by_entity[eid]
                        subjects[target]=dict(subjects[target],mention_ids=list(dict.fromkeys(subjects[target]['mention_ids']+subjects[gid]['mention_ids'])))
                    else:
                        by_entity[eid]=gid;coalesced[gid]=eid
                normalized=coalesced
            selected_entities=set(normalized.values())
            for gid,eid in normalized.items():
                subject=subjects[gid]
                candidate=next(c for c in subject['candidates'] if c['entity_id']==eid)
                old=subject.get('confirmation')
                index = BY_ENTITY.get(eid)
                if (old and old['entity_id']==eid and (not index or 'market_quote' in old.get('operations', []))
                        and (old['snapshot_id']!=sid or
                        set(old.get('mention_ids',[gid]))>=set(subject['mention_ids']))):
                    continue
                mid=subject['mention_ids'][0]
                if subject.get('merge_reason')=='name_code_conflict':
                    mid=next(m for m in subject['mention_ids'] if mentions[m]['resolved_entity_id']==eid)
                raw=mentions[mid]['raw_text']
                aliases={mentions[m]['raw_text'] for m in subject['mention_ids']
                    if subject.get('merge_reason')!='name_code_conflict' or mentions[m]['resolved_entity_id']==eid}
                aliases.add(candidate['canonical_name'])
                # 改选撤销整个对象组及其别名回执，其他独立对象保持有效。
                references={'它们','他们','这两家','这家公司','这只股票','它','该公司','该股'}
                aliases-=references
                candidate_ids={c['entity_id'] for mid in subject['mention_ids'] for c in mentions[mid]['candidates']}
                for prior in db.entities.candidates(principal, session):
                    previous=json.loads(prior['payload'])
                    previous_aliases=set(previous.get('mention_texts',[previous['mention']]))|{previous['label']}
                    changing=(previous['entity_id'] in candidate_ids and previous['entity_id'] not in selected_entities
                        and aliases & (previous_aliases-references))
                    # The two sides of a name/code conflict can have no alias
                    # in common. Only one answer may own this subject slot.
                    same_slot=(previous['snapshot_id']==sid and previous.get('subject_id')==gid)
                    if same_slot or changing or previous['entity_id']==eid:
                        db.entities.revoke(prior['id'])
                cid=str(uuid.uuid4());item={'confirmation_id':cid,'entity_id':eid,'entity_type_code':candidate['entity_type_code'],'label':candidate['canonical_name'],'mention':raw,'snapshot_id':sid,'version':version,'expires_at':snapshot['expires_at'],'source':'native_user_answer'}
                if grouped:item.update(subject_id=gid,mention_ids=subject['mention_ids'],mention_texts=sorted(aliases),confirmation_protocol='discussion_subjects_v1')
                details=snapshot.get('entity_details',{}).get(eid,{})
                item.update(identifiers=details.get('identifiers',{}),attributes=details.get('attributes',{}),source_evidence=details.get('source_evidence'))
                item.update(instrument_key=details.get('instrument_key'),identity_version=details.get('identity_version'))
                item['expires_at']=min(snapshot['expires_at'],details.get('expires_at') or snapshot['expires_at'])
                market = item['identifiers'].get('exchange')
                if market in ('BSE', 'HKEX'):
                    item.update(exchange=market, currency=item['attributes'].get('currency'), operations=[])
                elif index and index.confirmed_by(item):
                    item.update(execution_entity_id=eid, exchange=index.exchange, operations=['market_quote'])
                elif eid.startswith(('SEC:CN:A:','CO:CN:A:')):
                    code=eid.split(':')[-1]
                    market = market or ('SSE' if code.startswith('6') else 'SZSE')
                    scope({'entity_id':'SEC:CN:A:'+code, 'exchange':market, 'operation':'quote_snapshot'})
                    item.update(execution_entity_id='SEC:CN:A:'+code, exchange=market)
                    item['operations']=['company_profile','financial_summary','news','announcements'] if eid.startswith('CO:') else ['quote_snapshot','company_profile','financial_summary','market_quote','market_technical','news','announcements','market_brief']
                elif item['entity_type_code']=='ENTITY_01_02' and item['identifiers'].get('exchange') in {'SSE','SZSE'}:
                    code=item['identifiers'].get('fund_code')
                    item.update(execution_entity_id='FUND:CN:'+code,exchange=item['identifiers']['exchange'],operations=['quote_snapshot'])
                else:item['operations']=[]
                db.entities.confirm(
                    identifier=cid,
                    principal=principal,
                    session=session,
                    snapshot_id=sid,
                    mention_id=gid,
                    entity_id=eid,
                    payload=canonical(item),
                    source_call=source_call,
                    expires_at=item['expires_at'],
                )
            db.entities.record_answer(sid, source_call, fingerprint)
            return answer_view(self._snapshot(db,principal,session,sid,version,now))

    def validate(self,principal,session,cid,eid,operation=None):
        self.context(principal,session)
        with self.repo.session() as db:
            row=db.entities.owned(cid, principal, session, self.repo.clock())
            if not row:raise Invalid('缺少有效的本对话实体确认，请重新选择对象')
            item=json.loads(row['payload'])
            if candidate_invalid(item['entity_id'],item,self.repo.clock()):
                raise Invalid('证券身份已变化或过期，请重新核对')
            # 公司身份可明确映射到其已确认证券关联供受控公司研究使用。
            expected=item['entity_id']
            if operation is not None and expected.startswith('INDEX:'):
                index = BY_ENTITY.get(expected)
                if (not index or not index.confirmed_by(item) or item.get('exchange') != index.exchange
                        or item.get('execution_entity_id') != expected or operation != 'market_quote'):
                    raise Invalid('当前确认的指数不支持此委托，请核对指数和市场')
            if expected.startswith('CO:CN:A:') and operation in ('company_profile','financial_summary','news','announcements'):
                expected=expected.replace('CO:CN:A:','SEC:CN:A:')
            if item.get('entity_type_code')=='ENTITY_01_02' and operation=='quote_snapshot' and item.get('execution_entity_id'):
                expected=item['execution_entity_id']
            if operation is not None and operation not in item.get('operations',[]):raise Invalid('已确认对象不支持此研究操作')
            if expected!=eid:raise Invalid('研究对象与用户确认不一致')
            return item
