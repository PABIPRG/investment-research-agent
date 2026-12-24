"""实体确认由原生问答桥写入；身份和期限由程序持有，不接受模型声明已确认。"""
import json
import uuid
from .resolution import resolve, directory as default_directory
from ..contracts import Invalid, canonical, text
from ..execution import digest
from ..index_quotes import BY_ENTITY

TTL=3600


class EntityConfirmation:
    def __init__(self,repo,directory=default_directory):self.repo,self.directory=repo,directory
    def context(self,principal,session):
        text(principal,'principal',200);text(session,'session',200)
    def current(self,principal,session):
        self.context(principal,session)
        with self.repo.connection() as db:
            return [json.loads(r['payload']) for r in db.execute('SELECT payload FROM entity_confirmations WHERE principal=? AND session=? AND active=1 AND expires_at>?',(principal,session,self.repo.clock()))]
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
        result['requires_confirmation']=any(not s.get('confirmation') for s in subjects) or not subjects
    def resolve(self,principal,session,query,mention_texts=None):
        self.context(principal,session)
        text(query,'query',2000)
        if mention_texts is not None:
            if not isinstance(mention_texts,list) or len(mention_texts)>12:raise Invalid('提及列表无效')
            for mention in mention_texts:
                if text(mention,'mention',100) not in query:raise Invalid('提及必须来自用户原文')
        prior=self.current(principal,session)
        catalog=self.directory(query,mention_texts) if self.directory is default_directory else self.directory()
        from .instrument_discovery import compose
        catalog=compose(self.repo,principal,session,query,catalog,ttl=TTL)
        result=resolve(query,catalog,prior,mention_texts)
        self._reuse_confirmations(result,prior)
        result['inferred_scope_status']=result['status']
        if result['requires_confirmation']:result['status']='pending_clarification'
        sid=str(uuid.uuid4());version=digest(result);expires=self.repo.clock()+TTL
        if result.get('identity_schema_version')!='2':expires=min(expires,result.get('source_expires_at') or expires)
        expires=min([expires]+[m['confirmation']['expires_at'] for m in result['mentions'] if m.get('confirmation')])
        result.update(snapshot_id=sid,version=version,expires_at=expires)
        with self.repo.connection(True) as db:db.execute('INSERT INTO entity_snapshots VALUES(?,?,?,?,?,?)',(sid,principal,session,version,canonical(result),expires))
        return result
    def snapshot(self,principal,session,sid,version):
        self.context(principal,session)
        with self.repo.connection() as db:
            row=db.execute('SELECT * FROM entity_snapshots WHERE id=? AND principal=? AND session=?',(sid,principal,session)).fetchone()
            if not row or row['version']!=version or row['expires_at']<=self.repo.clock():raise Invalid('候选已过期或不属于当前对话，请重新查询')
            result=json.loads(row['payload'])
            if result['provider_status']!='ok' and not any(d.get('usable_for_confirmation') for d in result.get('entity_details',{}).values()):raise Invalid('目录不可用，不能确认过期候选，请重试')
            for m in result['mentions']:
                if m.get('confirmation'):
                    self.validate(principal,session,m['confirmation']['confirmation_id'],m['confirmation']['entity_id'])
            # 快照身份/版本不变；确认状态始终投影本会话业务库，旧快照也不重复发问。
            self._reuse_confirmations(result,self.current(principal,session))
            answers=db.execute('SELECT mention_id,active,expires_at FROM entity_confirmations WHERE snapshot_id=? AND principal=? AND session=?',(sid,principal,session)).fetchall()
            answered={r['mention_id'] for r in answers}
            valid={r['mention_id'] for r in answers if r['active'] and r['expires_at']>self.repo.clock()}
            for subject in result.get('discussion_subjects',result['mentions']):
                gid=subject.get('subject_id') or subject['mention_id']
                if gid in answered-valid and not subject.get('confirmation'):
                    raise Invalid('此快照中的对象确认已过期或被改选取代，请按当前对象重新解析；不要重复确认旧快照')
            return result
    def confirm(self,principal,session,sid,version,choices,source_call):
        text(source_call,'native answer call',200)
        if not isinstance(choices,dict) or not choices:raise Invalid('尚未选择对象')
        with self.repo.connection(True) as db:
            snapshot=self.snapshot(principal,session,sid,version)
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
                binding=snapshot.get('entity_details',{}).get(eid,{})
                if binding.get('usable_for_confirmation') is False or (binding.get('expires_at') is not None and binding['expires_at']<=self.repo.clock()):
                    raise Invalid('所选候选来源不可用或已过期，请重新查询')
                if gid in normalized and normalized[gid]!=eid:raise Invalid('同一讨论对象不能选择不同身份')
                normalized[gid]=eid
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
            selected=[]
            selected_entities=set(normalized.values())
            for gid,eid in normalized.items():
                subject=subjects[gid]
                candidate=next(c for c in subject['candidates'] if c['entity_id']==eid)
                old=db.execute('SELECT * FROM entity_confirmations WHERE snapshot_id=? AND mention_id=? AND active=1',(sid,gid)).fetchone()
                index = BY_ENTITY.get(eid)
                if (old and old['entity_id']==eid
                        and (not index or 'market_quote' in json.loads(old['payload']).get('operations', []))
                        and set(json.loads(old['payload']).get('mention_ids',[gid]))>=set(subject['mention_ids'])):
                    selected.append(json.loads(old['payload']));continue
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
                for prior in db.execute('SELECT id,payload FROM entity_confirmations WHERE principal=? AND session=? AND active=1',(principal,session)).fetchall():
                    previous=json.loads(prior['payload'])
                    previous_aliases=set(previous.get('mention_texts',[previous['mention']]))|{previous['label']}
                    changing=(previous['entity_id'] in candidate_ids and previous['entity_id'] not in selected_entities
                        and aliases & (previous_aliases-references))
                    if changing or previous['entity_id']==eid:
                        db.execute('UPDATE entity_confirmations SET active=0 WHERE id=?',(prior['id'],))
                cid=str(uuid.uuid4());item={'confirmation_id':cid,'entity_id':eid,'entity_type_code':candidate['entity_type_code'],'label':candidate['canonical_name'],'mention':raw,'snapshot_id':sid,'version':version,'expires_at':snapshot['expires_at'],'source':'native_user_answer'}
                if grouped:item.update(subject_id=gid,mention_ids=subject['mention_ids'],mention_texts=sorted(aliases),confirmation_protocol='discussion_subjects_v1')
                details=snapshot.get('entity_details',{}).get(eid,{})
                item.update(identifiers=details.get('identifiers',{}),attributes=details.get('attributes',{}),source_evidence=details.get('source_evidence'))
                item.update(instrument_key=details.get('instrument_key'),identity_version=details.get('identity_version'))
                item['expires_at']=min(snapshot['expires_at'],details.get('expires_at') or snapshot['expires_at'])
                if index and index.confirmed_by(item):
                    item.update(execution_entity_id=eid, exchange=index.exchange, operations=['market_quote'])
                elif eid.startswith(('SEC:CN:A:','CO:CN:A:')):
                    code=eid.split(':')[-1]
                    item['execution_entity_id']='SEC:CN:A:'+code
                    item['exchange']='SSE' if code.startswith(('600','601','603','605','688','689')) else 'SZSE'
                    item['operations']=['company_profile','financial_summary','news'] if eid.startswith('CO:') else ['quote_snapshot','company_profile','financial_summary','market_quote','market_technical','news','market_brief']
                elif item['entity_type_code']=='ENTITY_01_02' and item['identifiers'].get('exchange') in {'SSE','SZSE'}:
                    code=item['identifiers'].get('fund_code')
                    item.update(execution_entity_id='FUND:CN:'+code,exchange=item['identifiers']['exchange'],operations=['quote_snapshot'])
                else:item['operations']=[]
                db.execute('INSERT INTO entity_confirmations VALUES(?,?,?,?,?,?,?,?,?,1)',(cid,principal,session,sid,gid,eid,canonical(item),source_call,item['expires_at']))
                selected.append(item)
            return {'confirmations':selected,'mandate_created':False,'guidance':'已确认讨论对象；尚未授权或创建持续委托。'}
    def validate(self,principal,session,cid,eid,operation=None):
        self.context(principal,session)
        with self.repo.connection() as db:
            row=db.execute('SELECT * FROM entity_confirmations WHERE id=? AND principal=? AND session=? AND active=1 AND expires_at>?',(cid,principal,session,self.repo.clock())).fetchone()
            if not row:raise Invalid('缺少有效的本对话实体确认，请重新选择对象')
            item=json.loads(row['payload'])
            # 公司身份可明确映射到其已确认证券关联供受控公司研究使用。
            expected=item['entity_id']
            if operation is not None and expected.startswith('INDEX:'):
                index = BY_ENTITY.get(expected)
                if (not index or not index.confirmed_by(item) or item.get('exchange') != index.exchange
                        or item.get('execution_entity_id') != expected or operation != 'market_quote'):
                    raise Invalid('当前确认的指数不支持此委托，请核对指数和市场')
            if expected.startswith('CO:CN:A:') and operation in ('company_profile','financial_summary','news'):
                expected=expected.replace('CO:CN:A:','SEC:CN:A:')
            if item.get('entity_type_code')=='ENTITY_01_02' and operation=='quote_snapshot' and item.get('execution_entity_id'):
                expected=item['execution_entity_id']
            if operation is not None and operation not in item.get('operations',[]):raise Invalid('已确认对象不支持此研究操作')
            if expected!=eid:raise Invalid('研究对象与用户确认不一致')
            return item
