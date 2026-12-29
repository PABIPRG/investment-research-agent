"""回测与持续影子计算；交易日对齐，失败不伪造现金收益。"""
from datetime import date,timedelta
from ..market.history_window import earliest_start
from ..research_entities.toolbox.context import ToolUnavailable
from .history import collect
from .legacy import strategies as calc, shadow, backtest_engine, regime
from .legacy.runtime import settings
from . import asset_pool as pools

LEGACY_MODEL_NOTE='legacy engine：虚拟资金、仅做多、分数股，不含费用、滑点和涨跌停约束。'

MODEL_NOTE='研究模拟：仅做多、分数份额、信号下一根开盘；回测末尾平仓、影子不平仓。费用为显式研究假设；未完整模拟撮合、T+1及涨跌停，不等于实盘可成交收益。'

def _versions_compatible(strategy):
    """legacy v2 要求与 VERSIONS 全等；插件 v2 允许 tier1-declarative-v1 规则语义版本。"""
    from .validation import VERSIONS,TIER1_RULE_SEMANTICS_VERSION
    if strategy.get('plugin_ref') is not None:
        if strategy.get('rule_semantics_version')!=TIER1_RULE_SEMANTICS_VERSION:return False
        return all(strategy.get(k)==v for k,v in VERSIONS.items() if k!='rule_semantics_version')
    return all(strategy.get(k)==v for k,v in VERSIONS.items())

def _requires_volume(strategy):
    return bool(strategy.get('requires_volume_verified')) or strategy.get('kind')=='volume_breakout'


def bar_fields(strategy):
    if strategy.get("kind") == "composable":
        from .composable import FIELDS
        return FIELDS
    return ("open","high","low","close") + (("volume",) if _requires_volume(strategy) else ())


def replay_bars(ev, through, fields=None):
    if ev.get("timeframe"):
        return [{k:r[k] for k in ("timestamp",*fields)} if fields else r
                for r in ev["records"] if r["timestamp"][:10] <= through]
    rows = [r for r in ev["records"] if r["date"] <= through]
    if not fields:
        return rows
    return [{k:r[k] for k in ("date",*fields)} for r in rows]

def _signal_series_for_strategy(df,strategy,*,plugin_registry=None,principal=None):
    """按策略冻结引用取信号；插件包缺失、停用或指纹不符一律 Fail-Closed，绝不回退旧算法。"""
    ref=strategy.get('plugin_ref')
    if ref is None:return calc.signal_series(df,strategy['kind'],strategy['params'])
    if plugin_registry is None or principal is None:
        raise ToolUnavailable('策略包注册表不可用，未核验插件规则；本次未生成结果')
    manifest=plugin_registry.get_manifest(principal,ref['package_id'],ref['version'],include_uninstalled=True)
    if manifest is None or manifest.get('checksum_sha256')!=ref.get('checksum_sha256'):
        raise ToolUnavailable('策略包不可用或内容指纹不符，不能静默更换算法')
    from .plugins import RunnerRegistry,StrategyPluginError
    try:
        return RunnerRegistry().get_runner(manifest).run(df,strategy['params'],manifest).signals
    except StrategyPluginError as exc:
        raise ToolUnavailable(f'策略包执行失败：{exc.message}') from None

def _legacy_backtest(strategy,payload,provider,clock):
    ins,outs,per,inside,outside,evidence={},{},{},[],[],[]
    for code in strategy['symbols']:
        rows,ev=collect(provider,code,payload['start_date'],payload['end_date'],clock,requires_volume=_requires_volume(strategy))
        evidence.append(ev)
        if len(rows)<40:raise ToolUnavailable('历史日线不足 40 根，未形成回测结论')
        df=calc._make_df(rows);sig=calc.signal_series(df,strategy['kind'],strategy['params'])
        di,si,do,so=calc.split_in_out(df,sig,.3)
        ti,to=calc.simulate_trades(di,si),calc.simulate_trades(do,so)
        inside+=calc.trades_to_decision_rows(ti,code,strategy['direction'])
        outside+=calc.trades_to_decision_rows(to,code,strategy['direction'])
        ins[code]=(di,si);outs[code]=(do,so)
        a,b=calc._symbol_trade_stats(ti),calc._symbol_trade_stats(to)
        per[code]={'in_winrate_pct':a['win_rate_pct'],'in_trades':a['trades'],'in_cum_ret_pct':a['cum_ret_pct'],
                   'out_winrate_pct':b['win_rate_pct'],'out_trades':b['trades'],'out_cum_ret_pct':b['cum_ret_pct'],
                   'oos_ok':bool(b['trades']>=1 and b['win_rate_pct'] is not None and b['win_rate_pct']>=50)}
    ci=calc.portfolio_equity_curve(ins,settings.shadow_initial_capital/len(ins))
    co=calc.portfolio_equity_curve(outs,settings.shadow_initial_capital/len(outs))
    si=backtest_engine.compute_summary(inside,engine_version='strategy-date-aligned-v1')
    so=backtest_engine.compute_summary(outside,engine_version='strategy-date-aligned-v1')
    si['portfolio']=calc.curve_stats(ci);so['portfolio']=calc.curve_stats(co)
    verification,passed,reason=calc._verification_outcome(so,4)
    return {'in_sample':si,'out_of_sample':so,'thresholds_pass':passed,'verification_status':verification,
       'reason':reason,'symbol_errors':{},'model_note':MODEL_NOTE,
       'extended_backtest':{'engine_version':'strategy-date-aligned-v1','per_symbol':per,
          'oos_ok_ratio_pct':round(100*sum(p['oos_ok'] for p in per.values())/len(per),1),
          'equity_curve':{'in':calc._trim_curve(ci,400),'out':calc._trim_curve(co,400)}}},evidence

def _history_start(strategy,docs,today):
    old = docs.get('shadows','meta:'+strategy['id']) or {}
    origin = (strategy.get('backtest') or {}).get('source_validation') or {}
    start = old.get('history_from') or origin.get('from') or (today-timedelta(days=1095)).isoformat()
    if date.fromisoformat(start) < earliest_start(today):
        raise ToolUnavailable('模拟历史超过 7 年上限，请重新核对回测和起点')
    return start


def shadow_result(strategy,docs,provider,today,clock,*,plugin_registry=None,principal=None):
    if strategy.get('kind')=='composable':
        from .composable import shadow_result as composed_shadow
        return composed_shadow(strategy,docs,provider,today,clock)
    if isinstance(strategy.get('asset_pool'),dict):return _pool_shadow(strategy,docs,provider,today,clock)
    if strategy.get('definition_version')==2:return _shadow_v2(strategy,docs,provider,today,clock,plugin_registry=plugin_registry,principal=principal)
    start=_history_start(strategy,docs,today);end=today.isoformat()
    frames={};evidence=[]
    for code in strategy['symbols']:
        rows,ev=collect(provider,code,start,end,clock,requires_volume=_requires_volume(strategy))
        if len(rows)<40:raise ToolUnavailable('影子验证需要至少 40 根历史日线用于指标预热')
        evidence.append(ev);frames[code]=calc._make_df(rows)
    # No mixed-as-of aggregate: a missing or stale symbol must not look like flat cash profit.
    days={str(df['date'].iloc[-1]) for df in frames.values()}
    if len(days)!=1:raise ToolUnavailable('各证券行情截止日期不一致，未写入混合日期净值')
    day=days.pop()
    if (today-date.fromisoformat(day)).days>5:raise ToolUnavailable('最新日线超过 5 个自然日，未作为当前影子证据')
    meta=docs.get('shadows','meta:'+strategy['id']) or {'track_from':day,'initial_capital':settings.shadow_initial_capital}
    if meta['track_from']<start:raise ToolUnavailable('影子跟踪起点超过本版有界重放窗口，需要先迁移完整记录')
    if day<meta['track_from']:raise ToolUnavailable('行情早于影子跟踪起点')
    updates=[];closed=[];symbols={};capital=meta['initial_capital']/len(frames)
    for code,df in frames.items():
        sig=calc.signal_series(df,strategy['kind'],strategy['params']);mask=df['date'].astype(str)>=meta['track_from']
        part=df[mask].reset_index(drop=True);signal=sig[mask].reset_index(drop=True)
        st=shadow._replay_pos(part,signal,capital,code);closed+=st['closed'];symbols[code]=st
        updates.append(('shadows',f'pos:{strategy["id"]}:{code}',st))
    nav=sum(s['equity'] for s in symbols.values())/meta['initial_capital']
    result={'name':strategy['name'],'kind':strategy['kind'],'symbols':strategy['symbols'],
       'initial_capital':meta['initial_capital'],'equity':round(nav*meta['initial_capital'],4),'nav':round(nav,6),
       'per_symbol':symbols,'symbol_errors':{},'closed_count':len(closed),'track_from':meta['track_from']}
    updates += [('shadows','meta:'+strategy['id'],meta),('shadows','trades:'+strategy['id'],
        shadow._merge_closed_trades(closed,docs.get('shadows','trades:'+strategy['id'])))]
    return day,result,updates,evidence


def cost_assumption(value=None):
    import math
    from ..contracts import Invalid
    value={'commission_bps':5,'slippage_bps':0,'sell_tax_bps':0} if value is None else value
    if not isinstance(value,dict) or set(value)!={'commission_bps','slippage_bps','sell_tax_bps'}:
        raise Invalid('费用须显式包含佣金、滑点和卖出税假设（bps）')
    if any(type(v) not in (int,float) or not math.isfinite(v) or not 0<=v<=100 for v in value.values()):
        raise Invalid('每项费用假设须为0–100bps有限数')
    return {k:float(v) for k,v in value.items()}


def effective_costs(strategy, payload):
    """The saved backtest owns the confirmed assumption; omission inherits it."""
    return cost_assumption(payload['costs'] if 'costs' in payload else
                           (strategy.get('backtest') or {}).get('costs'))


def _costed_portfolio(frames,costs,*,baseline=False):
    from .legacy.strategies_02 import costed_replay
    capital=settings.shadow_initial_capital/len(frames)
    paths={k:costed_replay(df,sig,capital,costs,buy_and_hold=baseline) for k,(df,sig) in frames.items()}
    series={k:dict(zip(frames[k][0]['date'].astype(str),v['equity'])) for k,v in paths.items()}
    dates=sorted({d for values in series.values() for d in values});last={k:capital for k in paths};nav=[]
    for day in dates:
        for k,values in series.items():
            if day in values:last[k]=values[day]
        nav.append(sum(last.values())/settings.shadow_initial_capital)
    curve={'date':dates,'nav':nav,'daily_return':[(nav[0]-1)*100]+[(nav[i]/nav[i-1]-1)*100 for i in range(1,len(nav))]}
    stats=calc.curve_stats(curve)
    # Initial cost belongs to the window: never normalize away the first fee.
    stats['portfolio_return_pct']=round((nav[-1]-1)*100,4)
    peak=1.;dd=0.
    for v in nav:peak=max(peak,v);dd=min(dd,v/peak-1)
    stats['portfolio_max_drawdown_pct']=round(dd*100,4)
    rows=[]
    for code,path in paths.items():
        rows+=calc.trades_to_decision_rows(path['trades'],code,'利好')
    summary=backtest_engine.compute_summary(rows,engine_version='strategy-date-aligned-v2');summary['portfolio']=stats
    # collect 已校验完整窗口；把曲线保留到本地回执，展示摘要时才省略。
    return {'summary':summary,'curve':curve,'per_symbol':paths,'fees':sum(p['fees'] for p in paths.values())}


def backtest(strategy,payload,provider,clock,*,plugin_registry=None,principal=None):
    if strategy.get('kind')=='composable':
        from .composable import backtest as composed_backtest
        return composed_backtest(strategy,payload,provider,clock)
    if isinstance(strategy.get('asset_pool'),dict):return _pool_backtest(strategy,payload,provider,clock)
    if strategy.get('definition_version',1)<2:
        report,evidence=_legacy_backtest(strategy,payload,provider,clock)
        report['model_note']='legacy engine：原无费用研究口径；结果原文保留，不按v2重算。'
        report['definition_version']=1
        return report,evidence
    if not _versions_compatible(strategy):raise ToolUnavailable('策略规则/引擎/数据版本不受支持；请重新预览，不能静默换算法')
    costs=effective_costs(strategy,payload);ins={};outs={};evidence=[]
    for item in strategy['securities']:
        rows,ev=collect(provider,item,payload['start_date'],payload['end_date'],clock,
                        requires_volume=_requires_volume(strategy))
        evidence.append(ev)
        if len(rows)<40:raise ToolUnavailable('历史日线不足40根，未形成回测结论')
        df=calc._make_df(rows)
        sig=_signal_series_for_strategy(df,strategy,plugin_registry=plugin_registry,principal=principal)
        di,si,do,so=calc.split_in_out(df,sig,.3)
        ins[item['code']]=(di,si);outs[item['code']]=(do,so)
    zero=cost_assumption({'commission_bps':0,'slippage_bps':0,'sell_tax_bps':0})
    gross={key:_costed_portfolio(frames,zero) for key,frames in [('in',ins),('out',outs)]}
    net={key:_costed_portfolio(frames,costs) for key,frames in [('in',ins),('out',outs)]}
    hold={key:_costed_portfolio(frames,costs,baseline=True) for key,frames in [('in',ins),('out',outs)]}
    hold_gross={key:_costed_portfolio(frames,zero,baseline=True) for key,frames in [('in',ins),('out',outs)]}
    sensitivity=[]
    for bps in (0,5,10):
        assumption=cost_assumption({'commission_bps':bps,'slippage_bps':0,'sell_tax_bps':costs['sell_tax_bps']})
        sensitivity.append({'single_side_bps':bps,'costs':assumption,
           'strategy':{k:_costed_portfolio(f,assumption)['summary']['portfolio'] for k,f in [('in',ins),('out',outs)]},
           'buy_and_hold':{k:_costed_portfolio(f,assumption,baseline=True)['summary']['portfolio'] for k,f in [('in',ins),('out',outs)]}})
    status,passed,reason=calc._verification_outcome(net['out']['summary'],4)
    per = {}
    for code in ins:
        a = calc._symbol_trade_stats(net['in']['per_symbol'][code]['trades'])
        b = calc._symbol_trade_stats(net['out']['per_symbol'][code]['trades'])
        per[code] = {
            'in_winrate_pct': a['win_rate_pct'],
            'in_trades': a['trades'],
            'in_cum_ret_pct': a['cum_ret_pct'],
            'out_winrate_pct': b['win_rate_pct'],
            'out_trades': b['trades'],
            'out_cum_ret_pct': b['cum_ret_pct'],
            'oos_ok': bool(b['trades'] >= 1 and b['win_rate_pct'] is not None and b['win_rate_pct'] >= 50),
        }
    from .validation import VERSIONS
    versions=dict(VERSIONS)
    versions['rule_semantics_version']=strategy.get('rule_semantics_version',VERSIONS['rule_semantics_version'])
    report={**versions,'rule_semantics':strategy['rule_semantics'],'model_note':MODEL_NOTE,
        'in_sample':net['in']['summary'],'out_of_sample':net['out']['summary'],
        'thresholds_pass':passed,'verification_status':status,'reason':reason,'symbol_errors':{},
        'costs':costs,'cost_note':'每次单边成交金额扣费；0为研究假设，不是实际免费；税假设独立，不代表税法',
        'initial_capital':settings.shadow_initial_capital,'gross':gross,'net':net,
        'buy_and_hold':{'gross':hold_gross,'net':hold,'method':'同证券/日期/数据/初始资金/等额分配/成本版本；每段首开盘买入、末收盘平仓'},
        'cost_sensitivity':sensitivity,'sample_split':{'in':.7,'out':.3,'note':'全序列因果指标预热；样本外独立现金开始；固定70/30不是独立前瞻验证'},
        'benchmark':{'tracking_index':None,'performance_benchmark':None,'regime_reference':None,'status':'unknown',
                     'note':'同标的买入持有为首对照；基金跟踪/业绩比较/环境独立，未核指数及汇率不回退沪深300'},
        'data_mode':sorted({ev['data_mode'] for ev in evidence}),
        'price_note':'none为价格回报，不含分红；qfq/hfq为供应商复权模拟，按查询时点与hash冻结，不称历史可见或已核总收益，不重复加分红',
        'sources':[{k:v for k,v in ev.items() if k!='records'} for ev in evidence],
        'extended_backtest':{'engine_version':VERSIONS['engine_version'],
            'per_symbol':per,
            'oos_ok_ratio_pct':round(100*sum(p['oos_ok'] for p in per.values())/len(per),1) if per else 0.0,
            'equity_curve':{k:net[k]['curve'] for k in ('in','out')}}}
    if strategy.get('plugin_ref'):report['plugin_ref']=strategy['plugin_ref']
    return report,evidence


def completion_reference(receipt):
    """v2 completion fits the existing core bound; full result stays in strategy_runs.

    Preserve the authoritative run and digest, never increase the core evidence bound.
    Legacy receipts retain their original shape.
    """
    from ..execution import digest
    report=receipt.get('backtest') or (receipt.get('strategy') or {}).get('backtest') or {}
    if report.get('definition_version')!=2 and (receipt.get('strategy') or {}).get('definition_version')!=2:return receipt
    run=receipt['run']; result={k:v for k,v in receipt.items() if k not in ('run','strategy','backtest','evidence','snapshot','evolution')}
    result.update(run={k:v for k,v in run.items() if k not in ('result','evidence')},
        strategy={k:v for k,v in (receipt.get('strategy') or {}).items() if k!='backtest'},
        result_ref={'owner':'strategy_runs','run_id':run['id'],'sha256':digest(run.get('result')),
                    'note':'完整曲线/成交/来源通过原策略查询读取；核心仅存有界完成引用'})
    result['strategy']['backtest']={k:report[k] for k in ('definition_version','engine_version','rule_semantics_version',
                'data_contract_version','cost_model_version','reason','verification_status','costs','data_mode') if k in report}
    if 'backtest' in receipt:result['backtest']=result['strategy']['backtest']
    if 'snapshot' in receipt:result['snapshot']={k:receipt['snapshot'][k] for k in ('trajectory_id','track_from','nav','costs','engine_version','breakpoint_reason')}
    if 'evolution' in receipt:result['evolution']={k:v for k,v in receipt['evolution'].items() if k not in ('per_strategy',)}
    return result


def _shadow_v2(strategy,docs,provider,today,clock,*,plugin_registry=None,principal=None):
    from ..execution import digest
    from .validation import VERSIONS,check_identities
    from .legacy.strategies_02 import costed_replay
    if not _versions_compatible(strategy):raise ToolUnavailable('影子策略版本不受支持，不能静默更换算法')
    check_identities(strategy['securities'],allow_saved=True)
    costs=cost_assumption((strategy.get('backtest') or {}).get('costs'))
    sid=strategy['id'];old=docs.get('shadows','meta:'+sid)
    versions={k:strategy.get(k,v) for k,v in VERSIONS.items()}
    basis={**versions,'kind':strategy['kind'],'params':strategy['params'],'direction':strategy['direction'],
        'identities':[[x['instrument_key'],x['identity_version']] for x in strategy['securities']], 'costs':costs}
    # 插件版本/内容指纹必须进入轨迹签名：升级插件必然开启新 trajectory_id，绝不拼接旧净值。
    if strategy.get('plugin_ref'):basis['plugin_ref']=strategy['plugin_ref']
    # Freeze the warmup anchor too: a sliding window changes RSI and the historical prefix.
    # At the history bound fail explicitly; never silently restart or extend it.
    same_basis=old and all(old.get('signature',{}).get(k)==v for k,v in basis.items())
    start=old.get('history_from') if same_basis else None
    origin = (strategy.get("backtest") or {}).get("source_validation") or {}
    start=start or origin.get("from") or (today-timedelta(days=365)).isoformat()
    if date.fromisoformat(start) < earliest_start(today):raise ToolUnavailable('影子历史超过 7 年上限，需要明确建立新版本轨迹')
    frames={};evidence=[]
    for item in strategy['securities']:
        rows,ev=collect(provider,item,start,today.isoformat(),clock,requires_volume=_requires_volume(strategy))
        if len(rows)<40:raise ToolUnavailable('影子验证需要至少40根历史日线预热')
        frames[item['instrument_key']]=calc._make_df(rows);evidence.append(ev)
    days={str(df['date'].iloc[-1]) for df in frames.values()}
    if len(days)!=1:raise ToolUnavailable('各证券行情截止日期不一致，未写入混合日期净值')
    day=days.pop()
    if (today-date.fromisoformat(day)).days>5:raise ToolUnavailable('最新日线超过5个自然日，未作为影子证据')
    signature={**basis,
        'sources':[{k:ev.get(k) for k in ('instrument_key','provider','endpoint','price_type','currency','calendar','adjustment','normalization_version','volume_unit','source_symbol','frequency','timezone','data_mode','data_contract_version')} for ev in evidence]}
    # A rolling backtest snapshot is evidence, not a trajectory configuration.
    # Keep existing v2 tracks only when the full normalized source contract matches;
    # the checkpoint below still rejects every historical prefix revision.
    old_signature={k:v for k,v in (old or {}).get('signature',{}).items() if k!='backtest_snapshot'}
    # Older v2 signatures omitted some source metadata. Admit the added fields
    # only with matching saved fields AND the unchanged checkpoint prefix below.
    old_sources=old_signature.get('sources',[])
    if len(old_sources)==len(signature['sources']) and all(
        all(current.get(k)==v for k,v in saved.items())
        for saved,current in zip(old_sources,signature['sources'])):
        old_signature['sources']=signature['sources']
    same_signature=old and old_signature==signature
    # A -> B -> A starts a new segment, never resurrects A across an unobserved gap.
    if origin:
        # A new agreement can legitimately start at the same close as an archived segment.
        signature['validated_basis'] = origin['basis']
        same_signature = old and old_signature == signature
    identity = [signature,(old or {}).get('trajectory_id'),day]
    if origin:
        identity.append(strategy.get('backtest_run'))
    tid=old['trajectory_id'] if same_signature else 'STJ_'+digest(identity)[:24]
    meta={**old,'signature':signature} if same_signature else None
    if not meta:
        meta={'trajectory_id':tid,'track_from':day,'initial_capital':settings.shadow_initial_capital,
            'signature':signature,'history_from':start,'breakpoint_reason':'新版本/身份/来源/费用断点；不拼接旧影子净值' if old else '首次前瞻跟踪，不补造过去影子收益'}
    if meta['track_from']<start:raise ToolUnavailable('影子起点超过有界重放窗口，需核对后迁移')
    if day<meta['track_from']:raise ToolUnavailable('行情早于影子跟踪起点')
    # Replay must retain the exact historical prefix; revisions cannot silently reset it.
    previous=docs.get('shadows',f'checkpoint:{sid}:{tid}')
    def prefix(through):
        return digest({k:replay_bars(ev,through,origin.get('bar_fields')) for k,ev in zip(frames,evidence)})
    if previous and prefix(previous['day'])!=previous['prefix_hash']:
        if origin:
            from .tracking import ContinuityBreak
            raise ContinuityBreak('历史行情已有修订，暂停本次模拟。请重跑回测并重新确认起点')
        raise ToolUnavailable('影子历史前缀已变化，拒绝改写既有轨迹；需重新预览建立新版本')
    paths={};gross={};hold={};closed=[];updates=[];capital=meta['initial_capital']/len(frames)
    for key,df in frames.items():
        sig=_signal_series_for_strategy(df,strategy,plugin_registry=plugin_registry,principal=principal)
        mask=df['date'].astype(str)>=meta['track_from']
        part=df[mask].reset_index(drop=True);signal=sig[mask].reset_index(drop=True)
        paths[key]=costed_replay(part,signal,capital,costs,liquidate=False)
        gross[key]=costed_replay(part,signal,capital,cost_assumption(dict(commission_bps=0,slippage_bps=0,sell_tax_bps=0)),liquidate=False)
        hold[key]=costed_replay(part,signal,capital,costs,buy_and_hold=True,liquidate=False)
        closed += [dict(t,symbol=key) for t in paths[key]['trades']]
    equity=sum(p['equity'][-1] for p in paths.values());nav=equity/meta['initial_capital']
    snapshot={**versions,'name':strategy['name'],'kind':strategy['kind'],'symbols':strategy['symbols'],
        'trajectory_id':tid,'track_from':meta['track_from'],'breakpoint_reason':meta['breakpoint_reason'],
        'costs':costs,'initial_capital':meta['initial_capital'],'equity':equity,'nav':nav,'per_symbol':paths,
        'gross_equity':sum(p['equity'][-1] for p in gross.values()),
        'buy_and_hold_equity':sum(p['equity'][-1] for p in hold.values()),'fees':sum(p['fees'] for p in paths.values()),
        'closed_count':len(closed),'symbol_errors':{},'model_note':MODEL_NOTE}
    updates=[('shadows','meta:'+sid,meta),('shadows',f'meta:{sid}:{tid}',meta),
        ('shadows',f'trades:{sid}',closed),('shadows',f'trades:{sid}:{tid}',closed),
        ('shadows',f'snapshot:{sid}:{tid}:{day}',snapshot),
        ('shadows',f'checkpoint:{sid}:{tid}',{'day':day,'prefix_hash':prefix(day)})]
    return day,snapshot,updates,evidence


def _pool_rows(trades):
    rows=[]
    for trade in trades:
        if trade.get('side')!='sell' or trade.get('ret_pct') is None:
            continue
        rows.append({
            'eval_status':'evaluated','key':trade['symbol']+'_'+trade['trade_date'],
            'ticker':trade['symbol'],'trade_date':trade.get('entry_date') or trade['trade_date'],
            'action':'买入','direction_expected':'up','position_recommendation':'long',
            'outcome':'win' if float(trade['ret_pct'])>2 else 'loss' if float(trade['ret_pct'])<-2 else 'neutral',
            'direction_correct':True if float(trade['ret_pct'])>2 else False if float(trade['ret_pct'])<-2 else None,
            'simulated_return_pct':float(trade['ret_pct']),'stock_return_pct':float(trade['ret_pct']),
            'hit_sl':None,'hit_tp':None,'first_hit':'not_applicable','first_hit_days':None,
            'exit_reason':'rebalance','exit_price':trade.get('exit_price'),
            'end_bar_date':trade.get('exit_date'),'n_forward_bars':1,
        })
    return rows


def _pool_backtest(strategy,payload,provider,clock):
    frames={};evidence=[]
    for code in strategy['symbols']:
        rows,ev=collect(provider,code,payload['start_date'],payload['end_date'],clock,requires_volume=_requires_volume(strategy))
        evidence.append(ev)
        if len(rows)<40:raise ToolUnavailable('资产池中的证券历史日线不足 40 根，未形成回测结论')
        frames[code]=calc._make_df(rows)
    try:
        prepared=pools.prepare(frames,strategy['kind'],strategy['params'],strategy['asset_pool'])
    except ValueError as exc:
        raise ToolUnavailable(str(exc)) from None
    dates=prepared['dates']
    if len(dates)<40:raise ToolUnavailable('资产池共同交易日不足 40 根')
    split=max(1,min(len(dates)-1,int(len(dates)*.7)))
    in_split=dates[split-1];out_start=dates[split]
    inside=pools.simulate(prepared,settings.shadow_initial_capital,end_date=in_split,force_close=True)
    outside=pools.simulate(prepared,settings.shadow_initial_capital,start_date=out_start,force_close=True)
    in_rows,out_rows=_pool_rows(inside['trades']),_pool_rows(outside['trades'])
    si=backtest_engine.compute_summary(in_rows,engine_version='asset-pool-v1')
    so=backtest_engine.compute_summary(out_rows,engine_version='asset-pool-v1')
    si['portfolio']=calc.curve_stats(inside['curve'])
    so['portfolio']=calc.curve_stats(outside['curve'])
    verification,passed,reason=calc._verification_outcome(so,4)
    per={}
    for code in prepared['symbols']:
        in_sells=[t for t in inside['trades'] if t.get('symbol')==code and t.get('side')=='sell']
        out_sells=[t for t in outside['trades'] if t.get('symbol')==code and t.get('side')=='sell']
        a=calc._symbol_trade_stats(in_sells);b=calc._symbol_trade_stats(out_sells)
        per[code]={
            'in_winrate_pct':a['win_rate_pct'],'in_trades':a['trades'],'in_cum_ret_pct':a['cum_ret_pct'],
            'out_winrate_pct':b['win_rate_pct'],'out_trades':b['trades'],'out_cum_ret_pct':b['cum_ret_pct'],
            'oos_ok':bool(b['trades']>=1 and b['win_rate_pct'] is not None and b['win_rate_pct']>=50),
        }
    return {
        'in_sample':si,'out_of_sample':so,'thresholds_pass':passed,'verification_status':verification,
        'reason':reason,'symbol_errors':{},'model_note':LEGACY_MODEL_NOTE,
        'asset_pool':{**strategy['asset_pool'],'candidate_count':len(prepared['symbols']),
                      'selection_rule':'技术规则过滤后按区间动量排序'},
        'extended_backtest':{
            'engine_version':'asset-pool-v1','per_symbol':per,
            'oos_ok_ratio_pct':round(100*sum(p['oos_ok'] for p in per.values())/len(per),1),
            'equity_curve':{'in':calc._trim_curve(inside['curve'],400),'out':calc._trim_curve(outside['curve'],400)},
            'rebalances':outside['rebalances'][-20:],
        },
    },evidence


def _pool_shadow(strategy,docs,provider,today,clock):
    start=_history_start(strategy,docs,today);end=today.isoformat()
    frames={};evidence=[]
    for code in strategy['symbols']:
        rows,ev=collect(provider,code,start,end,clock,requires_volume=_requires_volume(strategy))
        if len(rows)<40:raise ToolUnavailable('动态资产池影子验证需要每只证券至少 40 根历史日线')
        evidence.append(ev);frames[code]=calc._make_df(rows)
    try:
        prepared=pools.prepare(frames,strategy['kind'],strategy['params'],strategy['asset_pool'])
    except ValueError as exc:
        raise ToolUnavailable(str(exc)) from None
    day=prepared['dates'][-1]
    if (today-date.fromisoformat(day)).days>5:raise ToolUnavailable('最新共同日线超过 5 个自然日，未作为当前影子证据')
    meta=docs.get('shadows','meta:'+strategy['id']) or {'track_from':day,'initial_capital':settings.shadow_initial_capital}
    if day<meta['track_from']:raise ToolUnavailable('行情早于影子跟踪起点')
    state=pools.simulate(prepared,meta['initial_capital'],start_date=meta['track_from'])
    nav=state['equity']/meta['initial_capital']
    snapshot={
        'name':strategy['name'],'kind':strategy['kind'],'symbols':strategy['symbols'],
        'initial_capital':meta['initial_capital'],'equity':state['equity'],'nav':round(nav,8),
        'per_symbol':state['per_symbol'],'symbol_errors':{},'track_from':meta['track_from'],
        'closed_count':len([t for t in state['trades'] if t.get('side')=='sell']),
        'asset_pool':{**strategy['asset_pool'],'selected':state['selected'],
                      'latest_rebalance':state['rebalances'][-1] if state['rebalances'] else None},
    }
    closed=[{**t,'exit_date':t.get('exit_date'),'exit_price':t.get('exit_price')} for t in state['trades'] if t.get('side')=='sell']
    updates=[]
    for code,symbol in state['per_symbol'].items():
        updates.append(('shadows',f'pos:{strategy["id"]}:{code}',symbol))
    updates += [
        ('shadows','meta:'+strategy['id'],meta),
        ('shadows','trades:'+strategy['id'],shadow._merge_closed_trades(closed,docs.get('shadows','trades:'+strategy['id']))),
    ]
    return day,snapshot,updates,evidence
