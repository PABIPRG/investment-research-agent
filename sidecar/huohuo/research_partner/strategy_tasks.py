"""核心策略任务交接：复用 research_jobs → executions → attempts。"""
import json
from datetime import datetime, timezone
from ..contracts import Invalid, canonical
from ..execution import Conflict, digest
from .models import ResearchJob
from .strategy_plans import KIND, binding, read, assert_active, now

ACTIONS = ('events', 'backtest', 'shadow', 'recall', 'evolve', 'candidate')


def validate_execution_scope(value):
    if not isinstance(value, dict) or set(value) != {'kind','operation','mandate_id','revision','generation','job_id','action'}:
        raise Invalid('invalid internal strategy scope')
    if value['kind'] != 'strategy' or value['operation'] != 'strategy_task' or value['action'] not in ACTIONS:
        raise Invalid('unsupported strategy execution')
    if type(value['revision']) is not int or type(value['generation']) is not int or value['revision'] < 1 or value['generation'] < 0:
        raise Invalid('invalid strategy version')
    for key, prefix in [('mandate_id','MND_'),('job_id','JOB_')]:
        import re
        if not isinstance(value[key],str) or not re.fullmatch(prefix+r'[a-f0-9]{32}',value[key]): raise Invalid('invalid core binding')
    return value


class StrategyTasks:
    def __init__(self, service):
        self.service = service
        self.core = service.store.mandates
        self.store, self.repo = service.store, self.core.repo

    def enqueue(self, principal, policy, action, key, payload, event_id=None):
        assert_active(self.service, principal, policy['revision'])
        db = self.store.repositories; jid = 'JOB_'+digest([policy['mandate_id'],policy['revision'],policy['generation'],key])[:32]
        gateway = getattr(self.store,"source_gateway",None)
        if gateway:
            from ..data_plane.agreement_targets import lookup
            from ..data_plane.agreement_routes import status
            from ..strategies.background import _eligible
            from ..strategies.storage import Documents
            sid = payload.get("strategy_id")
            if action not in ("backtest","shadow") or action not in policy["actions"] or sid not in policy["strategy_ids"]:
                return None
            target = lookup(gateway.registry,principal,"strategy/"+sid)
            docs = Documents(self.store,principal)
            segment = None
            if action == "shadow" and payload.get("origin_run"):
                from ..strategies.tracking import automatic_origin
                if automatic_origin(docs,target) != payload["origin_run"]:
                    return None
            elif action == "shadow":
                from ..strategies.tracking import active
                if not active(docs,target):
                    return None
                meta = docs.get("shadows","meta:"+sid)
                if payload["day"] <= meta["through"]:
                    return None
                segment = meta["trajectory_id"]
                payload = {**payload,"segment":segment}
            if (status(gateway.registry,target) != "ready"
                    or _eligible(self.service,docs,action,sid,policy,
                                 revalidate=payload.get("revalidate") is True)):
                return None
            jid = "JOB_"+digest([jid,target.scope_key]+([segment] if segment else []))[:32]
        old = db.jobs.exists(jid)
        if old: return jid
        at = now(self.service)
        job = ResearchJob(job_id=jid,mandate_id=policy['mandate_id'],mandate_revision=policy['revision'],
            trigger_event_id=event_id, action='strategy.'+action, next_run_at=at, dedupe_key='strategy:'+jid,
            checkpoint=payload, budget={'max_attempts':1},cancel_generation=policy['generation'],created_at=at,updated_at=at)
        self.store.create_job(job)
        if gateway:
            db.jobs.bind_sources(jid, principal, target.key, target.scope_key)
        scope = dict(kind='strategy',operation='strategy_task',mandate_id=policy['mandate_id'],revision=policy['revision'],generation=policy['generation'],job_id=jid,action=action)
        ex = self.repo.create_strategy(principal,'core:'+jid,scope,'策略验证：'+action)
        db.jobs.bind_execution(
            ex['execution_id'], jid, policy['mandate_id'], policy['revision'], policy['generation'], 'none',
        )
        return jid

    def route_event(self, event):
        mid = event.payload.get('mandate_id')
        m = self.store.get_mandate_internal(mid) if mid else None
        rev = self.store.get_revision(mid,m.current_revision) if m else None
        if not rev or rev.scope.get('kind') != KIND: return None
        if event.hook_type == 'strategy.source':
            if m.status!='tracking' or event.payload.get('revision')!=m.current_revision:return 0
            policy=read(self.service,m.principal_id)
            if not policy['event_candidates']:return 0
            source=event.payload['source_event_id']
            self.enqueue(m.principal_id,policy,'candidate','event:'+source,{'event_id':source},event.event_id)
            return 1
        # 建立、恢复、改约不触发证券 baseline，也不提前执行尚未到期的策略验证。
        if event.hook_type != 'schedule.due': return 0
        if m.status != 'tracking' or event.payload.get('revision') != m.current_revision: return 0
        from zoneinfo import ZoneInfo
        day = event.occurred_at.astimezone(ZoneInfo('Asia/Shanghai')).date().isoformat()
        if day != self.service.today().isoformat(): return 0
        policy = read(self.service,m.principal_id); count = 0
        for action in ACTIONS:
            subjects = policy['strategy_ids'] if action in policy['actions'] else ['strategy_pool'] if (action=='events' and policy['event_candidates']) or (action=='recall' and policy['archive_recall']) else []
            for sid in subjects:
                if self.enqueue(m.principal_id,policy,action,f'{day}:{sid}:{action}',{'day':day,'strategy_id':sid},event.event_id):
                    count += 1
        return count

    def route(self):
        """核心维护待执行时效与终态投影；从不重领未知的在途任务。"""
        db = self.store.repositories
        rows = db.jobs.unfinished_strategies()
        for row in rows:
            data = json.loads(row['checkpoint_json'])
            expired = row['status']=='queued' and data.get('day') and data['day'] < self.service.today().isoformat()
            if expired:
                db.executions.cancel(self.repo.clock(), row['id'])
                db.jobs.cancel_pending_strategy(row['job_id'])
            elif row['status'] in ('interrupted','cancelled'):
                db.jobs.end_strategy(
                    'failed' if row['status']=='interrupted' else 'cancelled',
                    '执行已中断，不自动重放' if row['status']=='interrupted' else '执行已取消', row['job_id'],
                )
                db.strategies.end_run(row['status'], '执行已中断或撤销；迟到结果不生效', self.repo.clock(), row['id'])

    def claim(self, principal, worker, lane='strategy'):
        self.repo.recover()
        self.core.tick()
        from ..strategies.legacy.runtime import runtime
        with self.store.transaction(), runtime(self.service.clock):
            job = self.repo.claim(worker,lane=lane,principal=principal)
            if job:
                scope = job['scope']; data = self.store.get_job(scope['job_id']).checkpoint
                job.update(job_id=scope['job_id'],task_kind='strategy',action=scope['action'],payload=data)
                if scope['action']=='candidate':
                    from ..strategies.legacy.priors import build_hint
                    from ..strategies.storage import Documents
                    event = json.loads(self.store.repositories.strategies.event_document(principal, data['event_id'])[0])
                    if event['observed_at'] < self.repo.clock()-86400:
                        self.complete(principal,scope['job_id'],job['lease_token'],{'status':'failed','error':'来源事件已过期','suggestions':[]})
                        return None
                    job.update(event=event,priors=build_hint(Documents(self.store,principal)),deadline=self.repo.clock()+120,
                        policy='strategy-candidate-v1',allowed_rules=['ma_cross','momentum','breakout','rsi_reversal','bollinger','volume_breakout'],max_candidates=3)
                self.store.repositories.jobs.claim_strategy(scope['job_id'])
            return job

    def bound(self, principal, jid, token, terminal=False):
        db = self.store.repositories
        row = db.jobs.strategy_attempt(jid, principal)
        if not row: raise Conflict('策略任务不存在或尚未领取')
        attempt, execution = self.repo._attempt(db,row['attempt_id'],token)
        if terminal and attempt['result_hash']: return row
        if getattr(self.store,"source_gateway",None):
            from ..data_plane.bound_jobs import available
            if not available(self.store,row["id"]):
                raise Conflict("计划成员或约定来源已变化")
        self.repo._active(db,row['attempt_id'],token)
        if json.loads(row['scope'])['action']=='candidate' and row['started_at']+120 <= self.repo.clock(): raise Conflict('模型任务已超过运行上限')
        return row

    def heartbeat(self, principal, jid, token):
        with self.store.transaction():
            row = self.bound(principal,jid,token)
            return self.repo.heartbeat(row['attempt_id'],token)

    def complete(self, principal, jid, token, receipt, input_hash=None):
        row = self.bound(principal,jid,token); scope = json.loads(row['scope'])
        from ..strategies.calculations import completion_reference
        stored_receipt=completion_reference(receipt)
        run = receipt.get('run',{})
        failed = receipt.get('status')=='failed' or run.get('status')=='failed'
        gateway = getattr(self.store,"source_gateway",None)
        result = {'status':'failed','error':receipt.get('error') or run.get('error') or '策略任务失败'} if failed else {
            'status':'succeeded','execution_id':row['id'],'scope':scope,'summary':receipt.get('note') or '策略研究任务已保存；候选采纳遵守用户确认，预授权的自进化结果可由程序自动应用',
            'evidence_ids':[self.repo.save_evidence(row['attempt_id'],token,{'status':'ok','scope':scope,'strategy_receipt':stored_receipt},
                            source_run=gateway.current if gateway else None)['evidence_id']]}
        result['strategy_receipt'] = stored_receipt
        if input_hash: result['strategy_input_hash'] = input_hash
        self.repo.finish(row['attempt_id'],token,result,_strategy_validated=True)
        self.core.receive_results(self.store.repositories)
        if stored_receipt is not receipt:
            receipt.clear();receipt.update(stored_receipt)
        return receipt

    def views(self, principal, candidates=False):
        rows = self.store.repositories.jobs.strategy_tasks(principal, int(candidates))
        result = []
        for row in rows:
            payload=json.loads(row['checkpoint_json']); state={'queued':'pending','succeeded':'completed'}.get(row['execution_status'],row['execution_status'])
            receipt=(json.loads(row['result']) if row['result'] else {}).get('strategy_receipt',{})
            error=row['last_error'] or receipt.get('error') or receipt.get('run',{}).get('error')
            if receipt.get('event_gaps'):error=receipt.get('note')
            if receipt.get('run',{}).get('status')=='skipped':state='skipped'
            result.append(dict(id=row['job_id'],**payload,action=row['action'].split('.')[1],status=state,run_id=row['run_id'],execution_id=row['execution_id'],mandate_id=row['mandate_id'],updated_at=datetime.fromisoformat(row['updated_at']).timestamp(),error=error))
        # 未迁成活动任务的旧记录只作为历史展示，不伪造 attempt 或重新执行。
        archived = self.store.repositories.legacy.unmigrated(principal, candidates)
        for row in archived:
            item=dict(row)
            for key in ('token_hash','worker_id','lease_until','started_at','result'):item.pop(key,None)
            item['archived']=True
            if item['status'] in ('pending','running'):
                item.update(status='cancelled' if item['status']=='pending' else 'interrupted',error='旧任务已归档，未扩大旧授权或自动重放')
            result.append(item)
        return sorted(result,key=lambda item:item['updated_at'],reverse=True)[:30]
