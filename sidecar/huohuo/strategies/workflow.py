"""明确确认后的单次流程；网络在事务外，写入在资格复核后一次提交。"""
from contextlib import contextmanager
import json
from datetime import datetime,timezone
from ..contracts import canonical,Invalid
from ..execution import Conflict
from .legacy import evolution,shadow,genome,regime,ledger
from .legacy.runtime import runtime,settings
from .calculations import backtest,shadow_result,MODEL_NOTE
from . import market, signals

# 七年 5 分钟行情约 8 万根，公开 SDK 单只需顺序读取 40 多页。
# 页面、聊天和后台计算的请求时限须覆盖这里的取数和结果写入。
STRATEGY_BUDGET = 270

def _bind_created(service, docs, sid, plan):
    """Bind recommended sources after save. Failure leaves the strategy unbound."""
    from ..data_plane.agreement_targets import lookup
    from ..data_plane.agreements import save_recommendation
    from ..data_plane.source_recommend import recommend
    if not plan:
        from .schedule import read
        enabled = read(service, docs.principal)["enabled"]
        return {"status": "skipped", "reason": "策略未加入后台验证。" if enabled else "后台验证已关闭。"}
    if not plan["ready"]:
        return {"status": "skipped", "reason": "请在策略列表中配置可用来源。"}
    registry = service.store.source_gateway.registry
    try:
        target = lookup(registry, docs.principal, "strategy/" + sid)
        current = recommend(registry, target)
        if (not current["ready"] or current["bindings"] != plan["bindings"]
                or current["grants"] != plan["grants"]):
            return {"status": "changed", "reason": "推荐来源或权限已变化，请重新确认资料源。"}
        saved = save_recommendation(registry, target, current, "create:" + sid)
        return {"status": "bound", "agreement_version": saved["agreement_version"]}
    except (Invalid, Conflict) as exc:
        return {"status": "failed", "reason": str(exc)}


@contextmanager
def _execution(service,docs,preview,run,payload,authorize):
    gateway = getattr(service.store, "source_gateway", None)
    if not gateway or preview["action"] not in ("backtest","shadow"):
        yield None
        return
    from ..data_plane.approved_execution import execution
    from ..data_plane.bound_jobs import resolve
    from ..data_plane.tasks import STRATEGY
    from .tracking import recheck_preview, member
    with service.store.read_snapshot():
        if authorize:
            row = service.store.repositories.strategies.execution_id(run, docs.principal)
            target, _, _ = resolve(service.store,row[0])
            if not target or target.kind != "strategy" or target.id != payload["strategy_id"]:
                raise Conflict("策略成员与确认的取数范围不一致")
        else:
            recheck_preview(docs,preview["action"],payload)
            target = member(docs,payload["strategy_id"]) if payload.get("source_stamp") else None
    if not target:
        if preview["action"] != "backtest":
            raise Invalid("请先核对模拟所需的资料源")
        with gateway.execution(actions=STRATEGY,budget=STRATEGY_BUDGET) as sources:
            sources.owner = "backtest/"+run
            yield sources
        return
    def cancelled():
        if not authorize:
            return False
        try:
            authorize()
            return False
        except (Conflict,Invalid):
            return True
    with execution(gateway,target,budget=STRATEGY_BUDGET,cancelled=cancelled) as sources:
        from .tracking import ContinuityBreak, pause
        if not authorize and payload["source_stamp"]["scope"] != target.scope_key:
            raise Conflict("来源约定已变化，请重新确认")
        try:
            yield sources
        except ContinuityBreak:
            pause(docs,sources,run,preview["state_version"])
            raise


def execute(service,docs,preview,run,payload,authorize=None,finalize=None,bind_sources=None):
    preview=dict(preview)
    db=service.store.repositories;sid=payload.get('strategy_id') or payload.get('id')
    action=preview['action'];evidence=[];updates=[];result={}
    try:
        with runtime(service.clock), _execution(service,docs,preview,run,payload,authorize) as sources:
            if authorize:authorize()
            if getattr(service.store, "source_gateway", None) and not sources and action in (
                    "backtest", "shadow", "events", "recall", "evolve", "apply"):
                from ..data_plane.tasks import WAITING
                raise Invalid(WAITING)
            strategy=docs.get('strategies',sid)
            if sources:
                from ..data_plane.tasks import STRATEGY
                from .sources import definition_inputs
                from . import tracking
                target = sources.approved.target if sources.approved else None
                actions = target.actions if target else STRATEGY
                references = definition_inputs(service.store,docs.principal,strategy,actions)
            if strategy and strategy.get("universe"):
                from .validation import membership_issue
                issue = membership_issue(strategy["universe"], action, payload.get("start_date"), payload.get("end_date"))
                if issue:
                    raise Invalid(issue)
            if action in ('evolve','apply'):
                from .validation import check_scope
                check_scope(docs,sid)
            if action=='events':
                from .event_sources import collect
                events=collect(service,payload['securities'])
            elif action=='backtest':
                report,evidence=backtest(strategy,payload,service.history,service.clock,
                    plugin_registry=getattr(service,'plugins',None),principal=docs.principal)
                result={'backtest':report}
            elif action=='shadow':
                today = service.today()
                if sources:
                    from datetime import date
                    if authorize and payload.get("origin_run"):
                        if tracking.automatic_origin(docs,target) != payload["origin_run"]:
                            raise Invalid(tracking.RECHECK)
                    elif authorize and (not tracking.active(docs,target)
                            or docs.get("shadows","meta:"+sid)["trajectory_id"] != payload.get("segment")):
                        raise Invalid(tracking.RECHECK)
                    prior = docs.get("shadows","meta:"+sid)
                    if not prior and tracking.forward_only(strategy):
                        if authorize or not payload.get("source_stamp"):
                            raise Invalid("首次正向模拟需要单独确认")
                        origin = {"through":payload["source_stamp"]["start"]}
                    else:
                        origin = tracking.verified(docs,strategy,target)
                    today = min(today,date.fromisoformat(sources.gateway._completed_cutoff()))
                    if not prior:
                        # Anchor the first point to the day shown for confirmation.
                        # More recent sessions belong to the next update.
                        start = date.fromisoformat(origin["through"])
                        if not 0 <= (today-start).days <= 5:
                            raise Invalid("回测截止日已不适合作为当前模拟起点，请更新回测再确认")
                        today = start
                day,snapshot,updates,evidence=shadow_result(strategy,docs,service.history,today,service.clock,
                    plugin_registry=getattr(service,'plugins',None),principal=docs.principal)
                if sources:
                    tracking.checkpoint(docs,target,strategy,sources.sources,evidence,snapshot,updates,run)
                result={'day':day,'snapshot':snapshot}
                values,ev=market.load(service,day,strategy)
                result.update(values);evidence+=ev
            elif action=='recall':
                day=service.today().isoformat()
                from .schedule import read
                result['markets']=[]
                for key in read(service,docs.principal)['strategy_ids']:
                    subject=docs.get('strategies',key)
                    if subject:
                        values,ev=market.load(service,day,subject);result['markets'].append(values);evidence+=ev
            # One transaction covers evidence, strategy, every action, child, archive and receipt.
            with service.store.transaction():
                current=db.strategies.run(run)
                if current['status']!='running':raise Conflict('运行已取消或中断，未写入迟到结果')
                if authorize:authorize()
                if docs.version()!=preview['state_version']:raise Conflict('计算期间策略或证据已变化，本次结果未生效；请刷新核对')
                from .schedule import check_enrollment_preview
                check_enrollment_preview(service, docs.principal, preview)
                if action in ('backtest','shadow','evolve','apply'):
                    from .validation import check_selection
                    check_selection(strategy)
                if action in ('evolve','apply'):
                    from .validation import check_scope
                    check_scope(docs,sid)
                stamp=datetime.fromtimestamp(service.clock(),timezone.utc).isoformat()
                auto_apply=False
                if action=='events':
                    from .planner import ingest
                    result.update(ingest(service,docs.principal,events))
                    result['event_count']=len(events)
                    result['event_gaps']=payload.get('event_gaps',[])
                    result['source_coverage']='partial' if result['event_gaps'] else 'complete'
                    result['note']='新闻已读取，候选由 DSH 单独研究；正式保存仍需确认' if events else '本次已读取来源没有新事件'
                    if result['event_gaps']:result['note']+='；ETF事件来源未就绪，对象级失败已记录，未影响授权A股分支'
                elif action=='recall':
                    from . import schedule,suggestions
                    for values in result.get('markets',[]):market.save(docs,day,values)
                    result.update(suggestions.recall(service,docs,schedule.read(service,docs.principal)))
                elif action=='schedule':
                    from .schedule import apply
                    result['automation']=apply(service,docs,payload)
                elif action=='signal_policy':
                    strategy={**strategy,'execution_policy':{
                        'paper_trade':payload['paper_trade'],
                        'signal_notifications':payload['signal_notifications'],
                        'evolution_notifications':payload['evolution_notifications'],
                        'auto_apply_evolution':payload['auto_apply_evolution'],
                    },'revision':strategy['revision']+1,'updated_at':stamp}
                    docs.set('strategies',sid,strategy)
                elif action=='accept_suggestion':
                    from .suggestions import accept
                    strategy=accept(service,docs,payload,stamp)
                    db.strategies.ensure_subject(run, docs.principal, strategy['id'])
                elif action=='create':
                    gateway = getattr(service.store, "source_gateway", None)
                    if gateway and (payload["source_evidence_ids"] or payload.get("universe")):
                        from .sources import membership_inputs, definition_proof
                        from ..data_plane.history import tool_inputs
                        refs = tool_inputs(gateway,docs.principal,preview["session"],payload["source_evidence_ids"])
                        refs.extend(membership_inputs(service.store,docs.principal,preview["id"],payload,preview["session"]))
                        gateway.ledger.bind(docs.principal,preview["session"],"definition",sid,refs,
                                            definition_proof(payload),role="filter")
                    saved = json.loads(preview["payload"]) if isinstance(preview.get("payload"), str) else preview
                    strategy={**payload,'revision':1,'status':'candidate','verification_status':'insufficient',
                        'backtest':{},'source':'user_confirmed_hypothesis','created_at':stamp,'updated_at':stamp,
                        'evolve':{'state':'active','tier':1}}
                    if (saved.get("auto_shadow") is True and bind_sources is not False
                            and (bind_sources is True or not saved.get("source_plan",{}).get("grants"))):
                        strategy["auto_shadow"] = True
                    source_type='research:'+payload['source_refs'][0]['tool'] if payload['source_refs'] else 'user_hypothesis'
                    strategy['gene']=genome.gene_for(strategy['kind'],strategy['params'],strategy['symbols'],
                                                    strategy['direction'],event_type=source_type,
                                                    asset_pool=strategy.get('asset_pool'))
                    strategy['source_kind']=source_type
                    ledger.record_candidate(docs,event={'event_type':source_type,'date':stamp[:10]},direction=strategy['direction'],symbol_codes=strategy['symbols'],date=stamp[:10])
                    docs.set('strategies',sid,strategy)
                elif action=='backtest':
                    if sources and target:
                        origin = tracking.validation(docs,target,sources.sources,evidence,report,strategy)
                        report['source_validation'] = origin
                        old = docs.get("shadows","meta:"+sid)
                        if tracking.discontinuity(old,origin,evidence):
                            tracking.archive(docs,sid,"实际来源、版本或计算口径已变化")
                    strategy={**strategy,'status':'active' if strategy['status']=='candidate' else strategy['status'],
                        'backtest_run':run,
                        'verification_status':report['verification_status'],'backtest':{**report,'ran_at':stamp},
                        'revision':strategy['revision']+1,'updated_at':stamp}
                    docs.set('strategies',sid,strategy)
                elif action=='shadow':
                    market.save(docs,day,result)
                    existing=(docs.get('shadow_equity',day) or {}).get('strategies',{}).get(sid)
                    kept,hibernated=shadow._regime_hibernation([strategy],docs,day)
                    if existing and (authorize or ((strategy.get('definition_version')==2 or snapshot.get('trajectory_id'))
                            and existing.get('trajectory_id')==snapshot.get('trajectory_id'))):
                        result.pop('snapshot',None)
                        result['skipped']='该交易日已有影子验证记录，未重复写入'
                    elif hibernated:
                        result.pop('snapshot',None)
                        result['skipped']='当前市场环境不在策略适配范围；本次冬眠，未写净值或模拟成交'
                    else:
                        if strategy["status"]=="candidate" and (strategy.get("universe") or {}).get("future_shadow"):
                            strategy={**strategy,"status":"active","revision":strategy["revision"]+1,"updated_at":stamp}
                            docs.set("strategies",sid,strategy)
                        for collection,key,value in updates:docs.set(collection,key,value)
                        old=docs.get('shadow_equity',day) or {'date':day,'strategies':{}}
                        old['strategies'][sid]=snapshot
                        old['overall_nav']=shadow._overall_nav(old['strategies'])
                        docs.set('shadow_equity',day,old)
                        result['signal_loop']=signals.record(
                            service,docs,strategy,day,snapshot,run,
                            [{k:v for k,v in ev.items() if k!='records'} for ev in evidence],
                            inputs=(*sources.sources,*references) if sources else (),
                        )
                elif action=='retire':
                    from .deletion import retire_strategy
                    strategy=retire_strategy(docs,strategy,stamp)
                elif action=='delete':
                    from .deletion import delete_strategy
                    result['deleted']=delete_strategy(service,docs,sid,stamp)
                # Evaluate only the approved member after an actual background checkpoint.
                assess = bool(action == 'shadow' and sources and target and authorize and result.get('snapshot')
                          and strategy.get('auto_shadow') is True and not tracking.forward_only(strategy)
                          and strategy.get('verification_status') == 'passed'
                          and strategy.get('backtest',{}).get('thresholds_pass') is True)
                if assess:
                    from .validation import check_scope
                    check_scope(docs,sid)
                if action in ('evolve','apply') or assess:
                    before=docs.all('strategies')
                    pool_scope=payload.get('scope')=='pool'
                    result['evolution']=evolution.evolve(docs,apply=action=='apply',preview_token=payload.get('preview_token'),strategy_id=sid,plugin_registry=getattr(service,'plugins',None))
                    auto_apply=(
                        (action=='evolve' or assess)
                        and not pool_scope
                        and isinstance(strategy,dict)
                        and (strategy.get('execution_policy') or {}).get('evolution_notifications') is True
                        and (strategy.get('execution_policy') or {}).get('auto_apply_evolution') is True
                        and result['evolution'].get('preview_status')=='pending'
                        and bool(result['evolution'].get('actions'))
                        and not any('entry_signal' in a for a in result['evolution']['actions'])
                    )
                    if auto_apply:
                        generated=result['evolution']
                        applied=evolution.evolve(
                            docs,apply=True,preview_token=generated['preview_token'],strategy_id=sid,plugin_registry=getattr(service,'plugins',None)
                        )
                        result['evolution']=applied
                        result['evolution_auto_apply']={
                            'applied':applied.get('preview_status')=='applied',
                            'applied_at':applied.get('applied_at'),
                            'action_count':len(applied.get('actions') or []),
                        }
                    if ((action=='evolve' or assess) and result['evolution'].get('actions')
                            and getattr(service.store,'notifications',None) is not None):
                        notifications=service.store.notifications
                        if pool_scope:
                            enabled=any(
                                item.get('status')=='active'
                                and (item.get('execution_policy') or {}).get('evolution_notifications') is True
                                for item in docs.all('strategies').values()
                            )
                            if enabled:
                                result['evolution_notification']=notifications.enqueue_evolution(
                                    docs.principal,'pool','整个策略池',result['evolution'],
                                    applied=auto_apply,
                                )
                        else:
                            policy=strategy.get('execution_policy') or {}
                            if (policy.get('evolution_notifications') is True
                                    or auto_apply):
                                result['evolution_notification']=notifications.enqueue_evolution(
                                    docs.principal,strategy['id'],strategy['name'],result['evolution'],
                                    applied=auto_apply,
                                )
                    if action=='apply' or auto_apply:
                        for key,value in docs.all('strategies').items():
                            if before.get(key)!=value:
                                value['revision']=before.get(key,{}).get('revision',0)+1
                                value['updated_at']=stamp
                                if not value.get('securities'):
                                    names={s['code']:s['name'] for rec in before.values() for s in rec.get('securities',[])}
                                    value['securities']=[{'code':code,'name':names.get(code,'证券名称待补充')} for code in value['symbols']]
                                parent=before.get(value.get('mutated_from'),{})
                                if parent:
                                    value['source_refs']=parent.get('source_refs',[])
                                    value['source_evidence_ids']=parent.get('source_evidence_ids',[])
                                    if not value.get('asset_pool') and parent.get('asset_pool'):
                                        value['asset_pool']=parent['asset_pool']
                                    value['gene']['scope']=parent.get('gene',{}).get('scope',value['gene'].get('scope',{}))
                                    value.setdefault('execution_policy',parent.get('execution_policy',{
                                        'paper_trade':False,
                                        'signal_notifications':False,
                                        'evolution_notifications':False,
                                        'auto_apply_evolution':False,
                                    }))
                                limit=300 if value.get('kind')=='composable' else 20 if isinstance(value.get('asset_pool'),dict) else 3
                                value['symbols']=list(value.get('symbols') or [])[:limit]
                                if value.get('securities'):
                                    value['securities']=value['securities'][:limit]
                                docs.set('strategies',key,value)
                                db.strategies.ensure_subject(run, docs.principal, key)
                        strategy=docs.get('strategies',sid)
                if action in ('create', 'accept_suggestion', 'apply', 'retire', 'delete', 'signal_policy') or auto_apply:
                    from .schedule import enroll_defaults
                    from .schedule import remove_stopped
                    remove_stopped(service,docs)
                    enroll_defaults(service, docs)
                if action == "create" and getattr(service.store, "source_gateway", None):
                    stored = json.loads(preview["payload"]) if isinstance(preview.get("payload"), str) else preview
                    plan = stored.get("source_plan") or {}
                    # Omitted bind_sources may auto-match only when no new grants are needed.
                    allow_bind = bind_sources is True or (bind_sources is None and not plan.get("grants"))
                    if allow_bind:
                        result["source_bind"] = _bind_created(service, docs, sid, plan)
                    else:
                        result["source_bind"] = {"status": "skipped",
                                                 "reason": "可在策略列表中确认推荐来源和使用范围。"}
                summaries=[{k:v for k,v in ev.items() if k!='records'} for ev in evidence]
                for i,ev in enumerate(summaries if sources else evidence):
                    db.strategies.add_evidence(run+':'+str(i), docs.principal, run, canonical(ev))
                if len(docs.all('strategies'))>100:raise Conflict('本次动作将超过 100 项策略上限，整批未应用')
                result.update(evidence=summaries,model_note=(result.get('backtest') or {}).get('model_note') or MODEL_NOTE)
                if sources:
                    sources.check()
                    proof = sources.gateway.ledger
                    if sources.approved:
                        from ..data_plane.bound_jobs import check_sources
                        check_sources(sources.approved.target,sources.sources)
                    # Screening data can determine membership without being a price column.
                    # Keep that dependency distinct from the actual calculation.
                    uses = [(ref,"filter",(),"strategy.selection") for ref in references]
                    for source in sources.sources:
                        if source["capability"]=="trading_calendar":
                            uses.append((source,"filter",("trade_date",),"strategy.sessions"))
                        else:
                            from .calculations import bar_fields
                            uses.append((source,"calculation",bar_fields(strategy),"strategy."+action))
                    proof.authorize(docs.principal,[*sources.sources,*references],actions)
                    proof.bind_inputs(docs.principal,run,action,run,uses,result)
                    if action=="backtest":
                        proof.bind_inputs(docs.principal,run,"backtest_summary",run,uses,strategy["backtest"])
                    else:
                        for signal in result.get("signal_loop",{}).get("signals",[]):
                            triggers = [(source,"trigger" if role=="calculation" else role,fields,formula)
                                        for source,role,fields,formula in uses]
                            proof.bind_inputs(docs.principal,run,"decision","signal:"+signal["id"],
                                              triggers,signals.notification_facts(signal))
                db.strategies.finish_run(
                    'skipped' if result.get('skipped') else 'completed', canonical(result), service.clock(),
                    run,
                )
                if action == "backtest" and sources and target and tracking.automatic_origin(docs,target):
                    from .schedule import read
                    policy = read(service,docs.principal)
                    if policy["enabled"] and "shadow" in policy["actions"] and sid in policy["strategy_ids"]:
                        day = service.today().isoformat()
                        result["shadow_job"] = service.tasks.enqueue(docs.principal,policy,"shadow",
                            "origin:"+run,{"day":day,"strategy_id":sid,"origin_run":run})
                receipt={'strategy':strategy,'run':service.run_view(db.strategies.run(run)),**result}
                if preview.get('id'):db.strategies.commit_preview(canonical(receipt), preview['id'])
                if finalize: finalize(receipt)
                return receipt
    except Exception as exc:
        # Rollback the entire domain transaction first; preserve a separate failed receipt.
        from ..research_entities.toolbox.context import ToolUnavailable
        detail=str(exc) if isinstance(exc,(Conflict,ToolUnavailable,Invalid)) else '策略计算失败，未将本次结果写入正式策略；请核对输入与资料来源'
        with service.store.transaction():
            r=db.strategies.run(run)
            if r['status']=='running':db.strategies.fail_run(detail, service.clock(), run)
            receipt={'strategy':docs.get('strategies',sid),'run':service.run_view(db.strategies.run(run))}
            if preview.get('id'):db.strategies.fail_preview(canonical(receipt), preview['id'])
            if finalize and receipt['run']['status']=='failed':
                try: finalize(receipt)
                except Conflict: pass
            return receipt
