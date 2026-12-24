"""环境上下文属于原策略领域；同一集合内按参考/方法/口径隔离，无新注册表。"""
from datetime import date, timedelta
from ..execution import digest
from .history import collect
from .legacy import regime
from .legacy.runtime import settings


def reference(strategy=None):
    legacy=not strategy or strategy.get('definition_version',1)<2
    funds=[s for s in (strategy or {}).get('securities',[]) if s.get('attributes',{}).get('asset_type')=='fund']
    if funds:
        # A preferred reference is not a verified series/currency/calendar contract.
        return {'reference_id':'INDEX:HSTECH' if len(funds)==1 and len(strategy['securities'])==1 and funds[0]['code']=='513180' else 'unbound:'+digest(sorted(s.get('instrument_key','unknown') for s in strategy['securities']))[:16],
            'method_version':'regime-v1','price_type':'unknown','currency':'unknown','calendar':'unknown',
            'status':'unknown','legacy':False,'reason':'ETF环境参考的指数序列、币种换算与收盘时差未经核验；不回退沪深300'}
    return {'reference_id':'INDEX:CSI300','method_version':'legacy-regime-v1' if legacy else 'regime-v1',
            'price_type':'index_close','currency':'CNY','calendar':'SSE','status':'supported','legacy':legacy}


def context_key(context):
    return 'ctx:'+digest({k:context[k] for k in ('reference_id','method_version','price_type','currency','calendar')})[:32]


def load(service, day, strategy=None):
    context=reference(strategy)
    values={'market_context':context}
    try:
        if context['status']!='supported':raise ValueError(context['reason'])
        if not hasattr(service.history,'index'):raise ValueError('没有基准来源')
        start=(date.fromisoformat(day)-timedelta(days=400)).isoformat()
        index,evidence=collect(lambda _,a,b:service.history.index(a,b),'000300',start,day,service.clock)
        if index[-1]['date']!=day:raise ValueError('基准日期落后于验证日')
        classified=regime.classify_regime([r['close'] for r in index],ma_fast=settings.regime_ma_fast,
            ma_slow=settings.regime_ma_slow,vol_window=settings.regime_vol_window,
            high_vol_ratio=settings.regime_high_vol_ratio,trend_dist_pct=settings.regime_trend_dist_pct)
        values['index']=index
        values['regime_record']={**classified,'date':day,'context':context}
        return values,[evidence]
    except Exception:
        note=context.get('reason','本期基准行情不可用或样本不足，环境未知，不据此冬眠或召回')
        values.update(regime_note=note,regime_record={'date':day,'regime':'unknown','context':context,'reason':note})
        return values,[]


def save(docs, day, result):
    context=result.get('market_context') or reference()
    record=result.get('regime_record') or {'date':day,'regime':'unknown','context':context,'reason':result.get('regime_note','基准样本不足')}
    prefix=context_key(context)
    index=result.pop('index',None)
    if index:docs.set('market_index',context['reference_id'] if context['legacy'] else prefix,{'context':context,'dates':{r['date']:r['close'] for r in index}})
    docs.set('market_regime',prefix+':'+day,record)
    docs.set('market_regime',prefix+':_latest',prefix+':'+day)
    if context['legacy']:
        docs.set('market_regime',day,record);docs.set('market_regime','_latest',day)


def latest(docs, strategy, day=None):
    context=reference(strategy);prefix=context_key(context)
    values=[v for k,v in docs.all('market_regime').items() if k.startswith(prefix+':') and isinstance(v,dict)
            and (not day or v.get('date','')<=day) and v.get('context')==context]
    if values:return max(values,key=lambda v:v['date'])
    if context['legacy']:
        old=regime.latest_regime(docs,as_of_date=day)
        if old and old.get('index_code','000300') in ('000300','sh.000300'):return old
    return {'date':day,'regime':'unknown','context':context,'reason':context.get('reason','缺少本上下文环境证据')}
