"""委托上下文绑定；不扩大已有单证券执行 Scope。"""
import json
from ..contracts import Invalid,canonical,text
from ..execution import Conflict,digest
from ..index_quotes import is_index
from ..research_partner.commands import MandateReviseRequest
from ..research_partner.models import EventEnvelope
from .collections import CollectionProvider

class InvestmentBinding:
    def __init__(self,core,investment):self.core,self.investment,self.store=core,investment,core.store
    def get(self,principal,mid):
        return self.describe(self.store.repositories.investment.collection(principal, mid))
    @staticmethod
    def describe(row):
        if not row:return None
        return {'collection':row['collection'],'mode':row['mode'],'bound_version':row['bound_version'],'members':json.loads(row['members']),'role':'research_context','execution_limit':'当前仍按委托明确证券执行，不自动展开为多证券研究。'}
    def bind(self,principal,body):
        if set(body)!={'mandate_id','collection','mode','expected_revision','expected_generation','expected_fact_version','request_key'}:raise Invalid('集合绑定字段无效')
        if body['mode'] not in ('fixed','dynamic'):raise Invalid('请选择固定或动态范围')
        key=text(body['request_key'],'请求标识',200);fingerprint=digest(body);mid=body['mandate_id']
        with self.store.transaction():
            db=self.store.repositories
            old=db.investment.receipt(principal, key)
            if old:
                if old['fingerprint']!=fingerprint:raise Conflict('请求标识冲突')
                from ..data_plane.mandate_reads import filter_results
                return filter_results(self.store,principal,json.loads(old['receipt']),local=True)
            view=self.core.get(principal,mid)
            if is_index(view['revision']['scope']):
                raise Invalid('指数点位提醒仅核对该指数，不能关联持仓或自选。')
            if view['mandate']['status']=='ended':raise Invalid('已结束委托不能绑定集合')
            if body['expected_revision']!=view['mandate']['current_revision'] or body['expected_generation']!=view['generation']:raise Conflict('委托版本已变化，请刷新')
            snap=CollectionProvider(self.investment,principal).read_snapshot(body['collection'])
            if snap['fact_version']!=body['expected_fact_version']:raise Conflict('投资事实已变化，请刷新')
            if snap['status']=='not_recorded':raise Invalid('尚未录入投资事实，不能将其当作空集合')
            revision=view['revision'];basis=dict(revision['basis']);basis['investment_collection']={'collection':body['collection'],'mode':body['mode'],'fact_version':snap['fact_version'],'members':snap['members'],'role':'research_context'}
            # 明确用户绑定才新增事实依赖；自选写入本身不产生任何委托。
            triggers=[x for x in revision.get('triggers',[]) if x.get('hook_type')!='investment.facts_revised']
            triggers.append({'hook_type':'investment.facts_revised','subject_ids':[] if body['mode']=='dynamic' else [x['entity_id'] for x in snap['members']]})
            self.core.service.revise(self.core.context(principal),mid,MandateReviseRequest(goal=revision['goal'],scope=revision['scope'],subjects=revision.get('subjects') or [{'entity_id':revision['scope']['entity_id']}],triggers=triggers,contact_policy=revision.get('contact_policy',{}),basis=basis,expected_revision=body['expected_revision'],idempotency_key=key))
            db.investment.bind_collection(
                principal, mid, body['collection'], body['mode'], snap['fact_version'],
                canonical(snap['members']),
            )
            db.mandates.increment_generation(mid)
            db.executions.cancel_bound_attempts(mid)
            db.executions.cancel_collection(mid)
            db.jobs.cancel_mandate(mid)
            result=self.core.get(principal,mid)
            db.investment.save_receipt(principal, key, fingerprint, canonical(result))
            return result
    def capture(self,principal,mid,execution_id):
        db=self.store.repositories;binding=self.get(principal,mid)
        if binding:
            snap=CollectionProvider(self.investment,principal).read_snapshot(binding['collection'],binding['bound_version'] if binding['mode']=='fixed' else None)
            version=snap['fact_version'];members=snap['members'];collection=binding['collection'];mode=binding['mode']
        else:
            # 未绑定集合时只固定事实版本，领取任务时再按该版本读取快照。
            row=db.investment.current_version(principal)
            version=row['version'] if row is not None else 0
            members=[];collection=mode=None
        db.investment.capture(principal, execution_id, version, collection, mode, canonical(members))
        return str(version)
    def publish(self):
        # 投资 outbox 与核心 inbox 同库，同事务交接；稳定 event_id 支持幂等重放。
        db=self.store.repositories
        for row in db.investment.pending():
            self.store.record_event(EventEnvelope(**json.loads(row['envelope'])))
            db.investment.mark_published(row['event_id'])
