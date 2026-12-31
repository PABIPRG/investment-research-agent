"""策略正式状态与确认凭证；所有业务变更在当前实例内持久化。"""
import json
import math
import time
import uuid
from datetime import datetime,timezone
from ..contracts import Invalid,canonical,text
from ..execution import Conflict,Missing,digest
from .storage import Documents
from .validation import exact,validate,identifier,check_selection
from .history import History
from .confirmation import action_summary,rule_text
from .legacy import evolution,priors
from .legacy.runtime import runtime
from .plugins import StrategyPluginRegistry,TIER1_DECLARATIVE

LABELS={'create':'保存研究策略','backtest':'运行回测','shadow':'更新影子验证','evolve':'生成进化预案','apply':'应用进化预案','retire':'停止策略验证','delete':'删除策略','signal_policy':'调整策略信号闭环'}


def _legacy_strategy_archive(db, principal, records):
    """Project imported strategy evidence without promoting it to current evidence."""
    by_legacy_id = {
        record.get('legacy_source_id'): record.get('id')
        for record in records
        if isinstance(record, dict) and record.get('legacy_source_id') and record.get('id')
    }
    if not by_legacy_id:
        return {}
    output = {}
    rows = db.transfer.strategy_archives(principal)
    for row in rows:
        try:
            document = json.loads(row['document'])
        except (TypeError, ValueError):
            continue
        if not isinstance(document, dict):
            continue
        source_id = str(row['source_id'])
        if source_id.startswith('shadow_equity:'):
            date = source_id.split(':', 1)[1]
            for legacy_id, snapshot in (document.get('strategies') or {}).items():
                strategy_id = by_legacy_id.get(str(legacy_id))
                if not strategy_id or not isinstance(snapshot, dict):
                    continue
                output.setdefault(strategy_id, {'shadow_days': [], 'evolutions': []})['shadow_days'].append({
                    'date': date,
                    'nav': snapshot.get('nav'),
                })
        elif source_id.startswith('evolution_previews:'):
            actions = [action for action in (document.get('actions') or []) if isinstance(action, dict)]
            for legacy_id, strategy_id in by_legacy_id.items():
                relevant = [
                    action for action in actions
                    if action.get('parent') == legacy_id or action.get('sid') == legacy_id
                ]
                if not relevant:
                    continue
                output.setdefault(strategy_id, {'shadow_days': [], 'evolutions': []})['evolutions'].append({
                    'id': source_id.split(':', 1)[1],
                    'preview_status': document.get('preview_status'),
                    'applied_at': document.get('applied_at'),
                    'actions': relevant,
                })
    for item in output.values():
        item['shadow_days'].sort(key=lambda day: str(day.get('date') or ''))
        item['evolutions'].sort(key=lambda event: str(event.get('applied_at') or ''), reverse=True)
    return output


class Strategies:
    def __init__(self,store,history=None,clock=time.time,event_source=None):
        self.store,self.history,self.clock=store,history or History(),clock
        self.event_source=event_source
        folder = store.instance_dir
        self.plugins=StrategyPluginRegistry(store,
            plugins_dir=folder / "strategy-plugins" if folder else None,
            clock=clock)
        self.store.strategies=self
        from ..research_partner.strategy_tasks import StrategyTasks
        self.tasks=StrategyTasks(self)
        from ..research_partner.strategy_upgrade import migrate
        migrate(self)
        from .schedule import enroll_defaults
        with self.store.transaction():
            principals = self.store.repositories.strategies.owners()
            for row in principals:
                enroll_defaults(self, Documents(self.store, row['principal']))
    def today(self):
        from zoneinfo import ZoneInfo
        now=datetime.fromtimestamp(self.clock(),ZoneInfo('Asia/Shanghai'))
        # Intraday bars are not completed evidence. Yesterday includes the last actual trading day via source.
        from datetime import timedelta
        return now.date() if now.hour>=16 else now.date()-timedelta(days=1)
    def recovery(self):
        from .background import recover
        recover(self)
        with self.store.transaction():
            self.store.repositories.strategies.interrupt_runs(self.clock())
            self.store.repositories.strategies.interrupt_previews()
    def owned(self,docs,sid):
        identifier(sid);record=docs.get('strategies',sid)
        if not record:raise Missing('策略不存在')
        return record
    def _plugin_manifest_for_create(self,principal,value):
        """解析用户选择的策略包：仅已启用的 Tier 1 声明式包可用于新建策略。"""
        exact(value,('package_id',),('version',))
        if not isinstance(value.get('package_id'),str) or not value['package_id'].strip():
            raise Invalid('所选策略包无效')
        version=value.get('version')
        if version is not None and (not isinstance(version,str) or not version.strip()):
            raise Invalid('所选策略包版本无效')
        plugin=self.plugins.get_plugin(principal,value['package_id'],version)
        if plugin is None or plugin['status']!='installed':raise Invalid('所选策略包不存在或已停用')
        if plugin['tier']!=TIER1_DECLARATIVE:raise Invalid('当前版本暂不支持该层级的策略包')
        manifest=self.plugins.get_manifest(principal,plugin['package_id'],plugin['version'])
        if manifest is None:raise Invalid('所选策略包不存在或已停用')
        return manifest
    def resolve_universe(self,payload):
        """将板块名称由程序解析成成员与能力/有效区间证据，模型不手写成员。"""
        if not isinstance(payload,dict) or 'universe' not in payload:return payload
        selector=payload['universe'];exact(selector,('name',),('as_of',))
        if 'securities' in payload:raise Invalid('板块标的池由程序解析，不能同时手填证券覆盖成员')
        if not isinstance(selector['name'],str) or not 1<=len(selector['name'].strip())<=40:raise Invalid('板块名称无效')
        if 'as_of' in selector and (not isinstance(selector['as_of'],str) or len(selector['as_of'])!=10):raise Invalid('板块日期须为 YYYY-MM-DD')
        resolved=self.history.universe(selector['name'].strip(),selector.get('as_of'))
        from ..investment.instruments import instrument
        members,excluded=[],[]
        for item in resolved.get('members',[]):
            try:
                if instrument(item['code'])['asset_type']!='stock':raise Invalid('非沪深 A 股')
                members.append({'code':item['code'],'name':item['name']})
            except Invalid:
                excluded.append({'code':item['code'],'name':item['name'],'reason':'组合条件仅支持沪深 A 股，已排除场内基金和其他市场证券'})
        if not 1<=len(members)<=300:raise Invalid('板块解析没有给出 1–300 只可确认证券，未建立策略')
        members.sort(key=lambda item: item['code'])
        historical=bool(resolved.get('historical_backtest'))
        evidence={'query':selector['name'].strip(),'canonical_name':resolved['canonical_name'],
            'universe_id':'cni:'+resolved['index_code'] if resolved.get('index_code') else 'ths:'+resolved['concept_code'],
            'source':resolved['source'],'source_url':resolved['source_url'],'as_of':resolved['as_of'],'fetched_at':resolved['fetched_at'],
            'snapshot_kind':resolved['snapshot_kind'],'historical_backtest':historical,'future_shadow':bool(resolved.get('future_shadow')),
            'member_count':len(members),'source_member_count':len(resolved.get('members',[])),'excluded_members':excluded,
            'members_sha256':digest(members),'notice':resolved['notice']}
        if historical:evidence.update(valid_from=resolved['membership_valid_from'],valid_to=resolved['membership_valid_to'])
        return {**payload,'securities':members,'universe':evidence}
    def read_membership(self,sector,universe):
        with runtime(self.clock):
            sector_result=None;universe_result=None
            if sector is not None:
                exact(sector,('index_code','as_of'))
                if sector['index_code']!='970035':raise Invalid('旧参数只兼容国证深证光伏；任意板块请使用 universe_name')
                if not isinstance(sector['as_of'],str) or len(sector['as_of'])!=10:raise Invalid('历史成分日期须为 YYYY-MM-DD')
                if not hasattr(self.history,'constituents'):raise Invalid('当前行情适配器未接入历史板块来源')
                sector_result=self.history.constituents(sector['index_code'],sector['as_of'])
            if universe is not None:
                if sector is not None:raise Invalid('历史成分查询不能同时使用两套参数')
                exact(universe,('name',),('as_of',))
                if not isinstance(universe['name'],str) or not 1<=len(universe['name'].strip())<=40:raise Invalid('板块名称无效')
                if 'as_of' in universe and (not isinstance(universe['as_of'],str) or len(universe['as_of'])!=10):raise Invalid('板块日期须为 YYYY-MM-DD')
                if not hasattr(self.history,'universe'):raise Invalid('当前行情适配器未接入板块标的池来源')
                universe_result=self.history.universe(universe['name'],universe.get('as_of'))
            return {**({'sector_constituents':sector_result} if sector_result is not None else {}),
                    **({'universe':universe_result} if universe_result is not None else {})}

    def read(self,principal,sid=None,request_key=None,sector=None,universe=None):
        membership = self.read_membership(sector,universe) if sector or universe else {}
        with self.store.read_snapshot(),runtime(self.clock):
            docs=Documents(self.store,principal)
            records=[self.owned(docs,sid)] if sid is not None else list(docs.all('strategies').values())
            if request_key is not None:text(request_key,'请求标识',200)
            rows = self.store.repositories.strategies.runs(principal, sid, request_key)
            from . import schedule,suggestions
            automation=schedule.read(self,principal)
            if getattr(self.store,"source_gateway",None):
                from ..data_plane.agreement_targets import strategies as members
                from ..data_plane.agreement_routes import status
                registry = self.store.source_gateway.registry
                targets = {t.id: t for t in members(registry, principal)}
                states = {key: status(registry, t) for key, t in targets.items()}
                automation = {**automation,"source_members":states}
                from ..data_plane.source_recommend import issue
                issues = {}
                for record in records:
                    if (record.get("status") not in ("active", "candidate")
                            or (record.get("evolve") or {}).get("state") == "retired"
                            or not (record.get("universe") or {}).get("future_shadow", True)):
                        continue
                    key = record["id"]
                    target = targets.get(key)
                    info = issue(registry, target, states.get(key), background=automation["enabled"])
                    issues[key] = {k: info[k] for k in ("status", "reason", "recover") if k in info}
                automation["source_issues"] = issues
                if "ready" not in states.values() or "backtest" not in automation["actions"]:
                    automation.update(source_status="waiting_for_binding",next_at=None,next_at_local=None)
                else:
                    automation["source_actions"] = [a for a in automation["actions"] if a in ("backtest","shadow")]
                    from .tracking import readiness
                    automation["simulation_members"] = {t.id:readiness(docs,t) for t in targets.values()
                        if states[t.id]=="ready" and t.state=="tracking" and not t.detail.get("history_only")}
            pool=evolution.status(docs,sid,include_history=False,plugin_registry=getattr(self,'plugins',None))
            pool.update(closed_loop_enabled=automation['enabled'] and not automation.get("source_status"),closed_loop_time=automation['daily_time'],
                        next_scheduled_run_at=automation['next_at'],next_scheduled_run_at_local=automation['next_at_local'],
                        schedule_timezone=automation['timezone'])
            jobs=self.tasks.views(principal)
            planner=self.tasks.views(principal,candidates=True)
            from .signals import read as read_signals
            signal_loop=read_signals(self,principal,sid)
            legacy_archive=_legacy_strategy_archive(self.store.repositories,principal,records)
            shadow_state={}
            records_by_id={s['id']:s for s in records}
            for day in sorted(docs.all('shadow_equity') or {}):
                row=docs.get('shadow_equity',day)
                for strategy_id,snapshot in ((row or {}).get('strategies') or {}).items():
                    if strategy_id not in records_by_id or not isinstance(snapshot,dict):
                        continue
                    record=records_by_id[strategy_id];meta=docs.get('shadows','meta:'+strategy_id) or {}
                    if (record.get('definition_version')==2 and
                            (not meta.get('trajectory_id') or snapshot.get('trajectory_id')!=meta.get('trajectory_id')
                             or snapshot.get('engine_version')!=record.get('engine_version'))):
                        continue
                    history=shadow_state.get(strategy_id,{}).get('history',[])
                    nav=snapshot.get('nav')
                    try:
                        valid_date=datetime.strptime(day,'%Y-%m-%d').strftime('%Y-%m-%d')==day
                    except (TypeError,ValueError):
                        valid_date=False
                    try:
                        valid_overall=sid is not None or float((row or {}).get('overall_nav') or 0)>0
                    except (TypeError,ValueError):
                        valid_overall=False
                    if valid_overall and valid_date and isinstance(nav,(int,float)) and not isinstance(nav,bool) and math.isfinite(nav) and nav>0:
                        history=(history+[{'date':day,'nav':nav}])[-60:]
                    shadow_state[strategy_id]={
                        'date':day,'nav':nav,'history':history,
                        'asset_pool':snapshot.get('asset_pool'),
                    }
            from .evolution_records import present_evolution
            from .tracking import archives
            return present_evolution({'background_jobs':jobs,'planner_jobs':planner,'automation':automation,'suggestions':suggestions.list_pending(self,principal),'priors':priors.build_hint(docs),'strategies':records,'pool':pool,
                'simulation_history':archives(docs,records_by_id),
                'attribution':evolution.attribution(docs,sid),'preview':evolution.current_preview(docs,sid),
                'strategy_positions':signal_loop['positions'],'strategy_signals':signal_loop['signals'],
                'legacy_archive':legacy_archive,
                'strategy_shadow':shadow_state,
                'runs':[self.run_view(r) for r in rows],
                'previews':{s['id']:evolution.current_preview(docs,s['id']) for s in records},
                'state_version':docs.version(),'mode':'scheduled' if automation['enabled'] else 'on_demand','model_note':__import__(__package__+'.calculations',fromlist=['MODEL_NOTE']).MODEL_NOTE,
                **membership})
    def run_view(self,row):
        result=json.loads(row['result']) if row['result'] else None
        subjects=[r[0] for r in self.store.repositories.strategies.subjects(row['id'], row['principal'])]
        return {'execution_id':row['execution_id'],'subjects':subjects,'id':row['id'],'strategy_id':row['strategy_id'],'request_key':row['request_key'],'action':row['action'],
            'status':row['status'],'created_at':row['created_at'],'updated_at':row['updated_at'],
            'error':row['error'],'evidence':(result or {}).get('evidence',[]),'result':result}
    def _prepared(self, principal, session, key, fingerprint, chat):
        old = self.store.repositories.strategies.prepared(principal,session,key)
        if old:
            if old["fingerprint"] != fingerprint:
                raise Conflict("同一请求标识不能更改内容")
            from .sources import membership_inputs
            command = json.loads(old["payload"])["command"]
            membership_inputs(self.store,principal,old["id"],command,session,chat)
            return self.preview_view(old)

    def prepare(self,principal,session,body,*,chat=False):
        exact(body,('request_key','action','payload'));text(session,'会话',200);text(body['request_key'],'请求标识',200)
        action=body['action']
        plugin_manifest=None
        raw_payload=body['payload']
        try:fp=digest(body)
        except (ValueError,TypeError):raise Invalid("策略参数中包含无效数值或格式") from None
        membership=[]
        if action=='create' and isinstance(raw_payload,dict) and 'universe' in raw_payload:
            if raw_payload.get("kind") != "composable":
                raise Invalid("板块成分只适用于组合条件")
            with self.store.read_snapshot():
                old=self._prepared(principal,session,body['request_key'],fp,chat)
                if old:return old
            from .sources import membership_actions
            from ..research_entities.toolbox.context import ToolUnavailable
            gateway=getattr(self.store,"source_gateway",None)
            try:
                if gateway:
                    with gateway.execution(actions=membership_actions(chat,save=True),budget=45) as run:
                        raw_payload=self.resolve_universe(raw_payload)
                        membership=list(run.sources)
                        if not membership:raise Invalid("板块成分缺少可核实的来源")
                else:
                    raw_payload=self.resolve_universe(raw_payload)
            except ToolUnavailable as exc:
                raise Invalid(str(exc)) from None
        if action=='create' and isinstance(raw_payload,dict) and 'plugin' in raw_payload:
            plugin_manifest=self._plugin_manifest_for_create(principal,raw_payload['plugin'])
        payload=validate(action,raw_payload,self.today(),plugin_manifest=plugin_manifest)
        if (action=='create' and payload.get('kind')=='composable' and not payload.get('universe')
                and getattr(self.store,'source_gateway',None)):
            from .validation import security_binding
            payload['securities']=[s if 'identity_version' in s else security_binding(s) for s in payload['securities']]
        from ..data_plane.tasks import check_strategy_action
        check_strategy_action(self.store,action,payload)
        with self.store.transaction(),runtime(self.clock):
            db=self.store.repositories;docs=Documents(self.store,principal)
            old=self._prepared(principal,session,body['request_key'],fp,chat)
            if old:return old
            source_detail = {}
            if action in ('evolve','apply'):
                from .validation import check_scope
                check_scope(docs,payload.get('strategy_id'))
            if action=='schedule':
                from .schedule import prepare
                summary=prepare(self,docs,payload)
            elif action=='signal_policy':
                current=self.owned(docs,payload['strategy_id'])
                if current['revision']!=payload['revision']:raise Conflict('策略已更新，请刷新后重新预览')
                summary=(f"{current['name']}；研究虚拟持仓：{'开启' if payload['paper_trade'] else '关闭'}；"
                         f"买卖信号通知：{'开启' if payload['signal_notifications'] else '关闭'}；"
                         f"自进化结果通知：{'开启' if payload['evolution_notifications'] else '关闭'}；"
                         f"自动应用自进化：{'开启' if payload['auto_apply_evolution'] else '关闭'}。"
                         '只更新策略模拟仓位和提醒，不修改真实持仓，不执行交易。')
            elif action=='accept_suggestion':
                from .suggestions import prepare
                suggestion,candidate=prepare(self,docs,payload)
                origin='归档召回' if suggestion['source_kind']=='archive' else '事件研究'
                names='、'.join(s['name']+'（'+s['code']+'）' for s in candidate['securities'])
                summary=f"保存{origin}候选：{candidate['name']}；证券：{names}；规则：{rule_text(candidate['kind'],candidate['params'])}；方向：{candidate['direction']}。保存为待回测策略。"
            elif action=='create':
                sources=[]
                from ..data_plane.history import tool_inputs
                tool_inputs(getattr(self.store,"source_gateway",None),principal,session,payload["source_evidence_ids"])
                for evidence_id in payload['source_evidence_ids']:
                    source=db.tools.source(evidence_id, principal, session)
                    if not source or not source['result'] or json.loads(source['result']).get('status')!='ok':raise Invalid('来源证据不属于本对话或没有有效结果')
                    sources.append({'id':evidence_id,'tool':source['tool_id']})
                payload['source_refs']=sources
                if docs.get('strategies',payload['id']):raise Conflict('同一规则与证券的策略已存在，请查看现有策略')
                if len(docs.all('strategies'))>=100:raise Invalid('当前实例最多保存 100 项策略')
                policy=payload['execution_policy']
                band=payload.get('universe')
                scope_text=(f"板块标的池 {band['canonical_name']}（{band['universe_id']}，纳入 {band['member_count']} 只"
                            +(f"，排除当前策略不支持的 {len(band['excluded_members'])} 只" if band['excluded_members'] else '')
                            +f"，时点 {band['as_of']}，{band['source']}）") if band else '、'.join(s['name']+'（'+s['code']+'）' for s in payload['securities'])
                summary=(f"{payload['name']}；{scope_text}；规则 {payload.get('rule_description') or rule_text(payload['kind'],payload['params'],plugin_manifest=plugin_manifest,description=payload.get('rule_description'))}。")
                if band:
                    summary+=(" 仅可在官方样本有效区间 %s 至 %s 回测；" % (band['valid_from'],band['valid_to'])
                              if band['historical_backtest'] else " 这是当前名单，须等待快照日之后完成的 K 线再开始正向影子跟踪，不能回填历史回测；")
                if isinstance(payload.get('asset_pool'),dict):
                    pool=payload['asset_pool']
                    summary+=(f"动态资产池：{len(payload['securities'])} 只候选，最多持有 {pool['top_n']} 只；"
                              f"每 {pool['rebalance_days']} 个交易日按 {pool['ranking_days']} 日动量排序并等权换股。")
                summary+=("保存为待验证候选。"
                         f"研究虚拟持仓：{'开启' if policy['paper_trade'] else '关闭'}；"
                         f"买卖信号通知：{'开启' if policy['signal_notifications'] else '关闭'}；"
                         f"自进化结果通知：{'开启' if policy['evolution_notifications'] else '关闭'}；"
                         f"自动应用自进化：{'开启' if policy['auto_apply_evolution'] else '关闭'}。"
                         '只更新策略模拟仓位和提醒，不修改真实持仓，不执行交易。')
                if payload.get('definition_version')==2:
                    summary+=f" 定义v2 / {payload['rule_semantics_version']} / {payload['engine_version']} / {payload['cost_model_version']} / {payload['data_contract_version']}；{payload['rule_semantics']}。"
                    summary+=' 对象：'+'、'.join(s['instrument_key']+' / '+s['attributes']['asset_type'] for s in payload['securities'])+'。场内OHLCV；A股qfq、ETF原始价；默认单边5bps佣金、0滑点/卖出税，另比较0/5/10bps及同标的买入持有；不是实际费率。'
                    if any(s['attributes']['asset_type']=='fund' for s in payload['securities']):summary+=' ETF影子使用独立费用轨迹，演进子策略需重新回测；未知环境不冬眠/召回，ETF事件来源未核验时拒绝开启。'
            elif payload.get('scope')=='pool':
                if payload['state_version']!=docs.version():raise Conflict('策略池已更新，请刷新后重新预览')
                if not docs.all('strategies'):raise Invalid('请先建立策略并积累验证记录')
                summary=f"{LABELS[action]}；范围为当前用户的整个策略池，按全部有效影子证据进行同批比较。"
                if action=='apply':
                    preview=evolution.current_preview(docs)
                    if not preview.get('valid') or preview.get('preview_token')!=payload['preview_token'] or not preview.get('actions'):raise Conflict('没有可应用的有效全池预案')
                    summary+=' 精确动作：'+action_summary(docs,preview['actions'])
            else:
                current=self.owned(docs,payload['strategy_id'])
                if action in ('backtest','shadow','evolve','apply'):check_selection(current)
                if current['revision']!=payload['revision']:raise Conflict('策略已更新，请刷新后重新预览')
                band=current.get('universe')
                if band and getattr(self.store,"source_gateway",None):
                    from .validation import membership_issue
                    issue = membership_issue(band,action,payload.get('start_date'),payload.get('end_date'))
                    if issue:
                        raise Invalid(issue)
                snapshot_forward=band and band.get('future_shadow') and not band.get('historical_backtest')
                if action=='shadow' and current['status']!='active' and not snapshot_forward:raise Invalid('先完成一次有效回测，才可开始影子验证')
                summary=f"{current['name']}；{LABELS[action]}；当前版本 {current['revision']}。"
                if action in ("backtest","shadow") and getattr(self.store,"source_gateway",None):
                    from .tracking import preview as source_preview
                    payload["source_stamp"], note = source_preview(docs,current,action)
                    source_detail["source_summary"] = note
                    if action=="shadow":
                        source_detail["starts_simulation"] = not payload["source_stamp"]["trajectory"]
                    summary += note
                if action=='delete':
                    summary+=' 将从当前策略列表移除，停止后台验证并清理模拟持仓、历史信号和进化数据；可恢复审计快照会保留。'
                if action=='backtest':
                    summary+=f" {payload['start_date']} 至 {payload['end_date']}，样本外30%。"
                    if current.get('kind')=='composable':
                        if 'costs' in body['payload']:raise Invalid('组合条件使用规则中已确认的费用，请勿额外指定费用')
                        summary+=' 按已确认的组合条件、K 线周期、成交时点和费用参数计算。'
                    elif current.get('definition_version')==2:
                        from .calculations import effective_costs
                        payload['costs']=effective_costs(current,payload)
                        c=payload['costs'];summary+=f" {current['rule_semantics']}；场内价（ETF未复权/A股供应商qfq）。单边佣金{c['commission_bps']}bps、滑点{c['slippage_bps']}bps、卖出税假设{c['sell_tax_bps']}bps；gross/net分列，同标的买入持有同费率，另列0/5/10bps。定义/规则/引擎/成本/数据版本冻结；基准未知不阻止手动回测。"
                        summary+=' 对象：'+'、'.join(s['instrument_key'] for s in current['securities'])+'。未复权仅价格回报；qfq按查询快照，不称已核总收益。'
                    else:
                        if 'costs' in body['payload']:raise Invalid('旧定义沿legacy无费用口径；显式费用需要新建v2策略，不静默忽略费用')
                        summary+=' legacy engine，沿原无费用口径，不按v2重算旧定义。'
                if action=='shadow':
                    if current.get('kind')=='composable':
                        summary+=f"按已收盘的 {current['rule']['timeframe']} K 线和约定费用更新模拟持仓，不补记起点前的收益。"
                    else:
                        summary+='只更新当前已完成日线的模拟记录，不补造过去的影子收益；v2使用独立版本轨迹、单边费用、末尾不平仓。环境未知仍运行基础影子，不据此冬眠或召回。'
                if action=='apply':
                    preview=evolution.current_preview(docs,current['id'])
                    if not preview.get('valid') or preview.get('preview_token')!=payload['preview_token'] or not preview.get('actions'):raise Conflict('没有可应用的有效预案')
                    summary+=' 将应用以下精确动作：'+action_summary(docs,preview['actions'])
            if action=='create' and payload.get('kind')=='composable':
                from .composable import rule_parts
                fields=[["研究范围",scope_text]]
                if band:
                    usage=(f"只可在 {band['valid_from']} 至 {band['valid_to']} 之间回测。"
                           if band['historical_backtest'] else "只跟踪名单确定后的行情，不能回测过去。")
                    fields.append(["名单用途",usage])
                fields.extend(rule_parts(payload))
                if not band or band["future_shadow"]:
                    modes=[label for key,label in (("paper_trade","更新模拟持仓"),("signal_notifications","买卖提醒"),
                           ("evolution_notifications","调整提醒"),("auto_apply_evolution","自动应用调整")) if policy[key]]
                    fields.append(["已开启","、".join(modes) or "无"])
                source_detail["review"]=fields
            if action in ('create', 'accept_suggestion'):
                from .schedule import enrollment_summary, read as read_plan
                enrollment = enrollment_summary(self, principal)
                gateway = getattr(self.store, "source_gateway", None)
                note = enrollment
                if gateway and enrollment:
                    note += " 确认资料源后才会自动取数。"
                elif gateway and action == "create":
                    note = (" 未加入当前后台计划，保存后可从列表加入。" if read_plan(self, principal)["enabled"]
                            else " 后台验证已关闭，本次只保存策略。")
                if "review" in source_detail:
                    source_detail["review"].append(["后台验证", note.strip() or "未加入后台计划。"])
                summary += note
                if gateway and action == "create" and enrollment:
                    from ..data_plane.agreement_targets import draft_strategy
                    from ..data_plane.source_recommend import describe_binding, describe_grants, recommend
                    draft = {**payload, "revision": 1, "status": "candidate"}
                    target = draft_strategy(gateway.registry, principal, draft, read_plan(self, principal))
                    rec = recommend(gateway.registry, target)
                    source_detail["source_plan"] = rec
                    if rec["ready"]:
                        names = "；".join(describe_binding(b) for b in rec["bindings"])
                        summary += " 将同时确认推荐资料源：" + names + "。"
                        if rec["grants"]:
                            notes = describe_grants(rec["grants"])
                            summary += " 需要扩大这些连接的使用范围：" + " ".join(notes)
                            summary += " 也可以只保存策略，稍后再确认来源和权限。"
                        if target.detail.get("forward_only"):
                            after = "确认来源后仍需单独确认模拟起点，只跟踪名单确定后的行情。"
                        elif target.detail.get("history_only"):
                            after = "确认来源后只能在名单有效期内回测。"
                        else:
                            after = "确认来源后，历史回测达标且后台影子验证开启时，自动以回测截止日建立模拟起点，积累样本后自动评估进化。"
                            source_detail["auto_shadow"] = True
                            if "review" in source_detail:
                                source_detail["review"].append(["自动影子验证", after])
                        rec["after_binding"] = after
                        summary += " " + after
                        if "review" in source_detail:
                            source_detail["review"].append(["推荐资料源", names])
                            if rec["grants"]:
                                source_detail["review"].append(["将扩大的使用范围", " ".join(notes)])
                    else:
                        summary += " 当前没有可确认的推荐来源，保存后仍需处理资料源，不会开始自动跟踪。"
                        if "review" in source_detail:
                            source_detail["review"].append(["推荐资料源", "暂无合格来源，保存后需另行处理。"])
            from .schedule import enrollment_version
            background_version = enrollment_version(self, principal)
            pid='SPV_'+uuid.uuid4().hex
            db.strategies.add_preview(
                identifier=pid,
                principal=principal,
                session=session,
                request_key=body['request_key'],
                fingerprint=fp,
                action=action,
                payload=canonical({'command':payload,'summary':summary,'background_version':background_version,**source_detail}),
                state_version=docs.version(),
                expires_at=self.clock()+1800,
                status='pending',
                result=None,
            )
            preview = self.preview_view(db.strategies.preview(pid))
            if membership:
                gateway.ledger.authorize(principal,membership,membership_actions(chat,save=True))
                gateway.ledger.bind(principal,session,"strategy_selection",pid,membership,payload["universe"],role="filter")
                if chat:
                    gateway.ledger.bind(principal,session,"context",digest([session,pid]),membership,preview,
                                        role="filter",formula="strategy_projection")
            return preview
    @staticmethod
    def preview_view(row):
        payload=json.loads(row['payload'])
        return {'preview_id':row['id'],'request_key':row['request_key'],'action':row['action'],
            'summary':payload['summary'],'expires_at':row['expires_at'],'status':row['status'],
            'requires_confirmation':True,
            **{k:payload[k] for k in ("source_summary","starts_simulation","review","source_plan") if k in payload}}
    def commit(self,principal,session,body):
        from .workflow import execute
        exact(body,('preview_id','request_key'),('bind_sources',));text(body['preview_id'],'确认凭证',100)
        if 'bind_sources' in body and type(body['bind_sources']) is not bool:
            raise Invalid('请核对待确认的资料源选项')
        bind_sources = body.get('bind_sources')
        with self.store.transaction(),runtime(self.clock):
            db=self.store.repositories;docs=Documents(self.store,principal)
            row=db.strategies.owned_preview(body['preview_id'], principal, session)
            if not row:raise Missing('确认凭证不存在')
            if row['request_key']!=body['request_key']:raise Conflict('请求标识不匹配')
            if row['result']:return json.loads(row['result'])
            if row['status']!='pending':raise Conflict('本请求已开始或已中断，请查询运行记录，不要重复提交')
            if self.clock()>row['expires_at'] or docs.version()!=row['state_version']:raise Conflict('预览已过期或策略数据已更新，请重新预览确认')
            from .schedule import check_enrollment_preview
            check_enrollment_preview(self, principal, row)
            command=json.loads(row['payload'])['command']
            from .tracking import recheck_preview
            recheck_preview(docs,row['action'],command)
            if row["action"] == "create":
                from ..data_plane.history import tool_inputs
                tool_inputs(getattr(self.store,"source_gateway",None),principal,session,command["source_evidence_ids"])
                from .sources import membership_inputs
                membership_inputs(self.store,principal,row["id"],command,session)
            from ..data_plane.tasks import check_strategy_action
            check_strategy_action(self.store,row['action'],command)
            if row['action']=='create':
                check_selection(command,allow_saved=False)
            elif row['action'] in ('backtest','shadow','evolve','apply'):
                check_selection(docs.get('strategies',command.get('strategy_id')))
            db.strategies.start_preview(row['id'])
            run='SRN_'+uuid.uuid4().hex;payload=json.loads(row['payload'])['command']
            sid=payload['id'] if row['action']=='create' else payload.get('strategy_id','strategy_pool')
            if row['action']=='schedule':sid='strategy_plan'
            if row['action']=='accept_suggestion':
                from .suggestions import prepare
                _,candidate=prepare(self,docs,payload);sid=candidate['id']
            db.strategies.create_run(
                identifier=run,
                principal=principal,
                strategy_id=sid,
                request_key=row['request_key'],
                action=row['action'],
                status='running',
                created_at=self.clock(),
                updated_at=self.clock(),
                source_version=row['state_version'],
                result=None,
                error=None,
            )
            subjects=list(docs.all('strategies')) if payload.get('scope')=='pool' else payload['strategy_ids'] if row['action']=='schedule' else [sid]
            for subject in subjects:db.strategies.add_subject(run, principal, subject)
        return execute(self,docs,row,run,payload,bind_sources=bind_sources)
    def cancel(self,principal,body):
        exact(body,('run_id',));text(body['run_id'],'运行标识',100)
        with self.store.transaction():
            db=self.store.repositories;r=db.strategies.owned_run(body['run_id'], principal)
            if not r:raise Missing('运行记录不存在')
            if r['execution_id'] and r['status']=='running': self.tasks.repo.cancel_job(principal,r['execution_id'])
            if r['status']=='running':db.strategies.cancel_run(self.clock(), r['id'])
            return self.run_view(db.strategies.run(r['id']))

    def background_tick(self,principal):
        from .background import tick
        return tick(self,principal)
    def ingest_events(self,principal,events):
        from .planner import ingest
        return ingest(self,principal,events)
    def planner_claim(self,principal,worker_id):
        from .planner import claim
        return claim(self,principal,worker_id)
    def planner_heartbeat(self,principal,job_id,token):
        from .planner import heartbeat
        return heartbeat(self,principal,job_id,token)
    def planner_finish(self,principal,job_id,token,result):
        from .planner import finish
        return finish(self,principal,job_id,token,result)
