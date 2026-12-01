"""独立策略新闻采集范围；复用注入来源，不依赖持续委托存在。"""
from ..contracts import Invalid

MAX_SECURITIES = 20


def scope(docs, policy, *, allow_partial=False):
    securities = {}
    for sid in policy['strategy_ids']:
        for value in (docs.get('strategies', sid) or {}).get('securities', []):
            securities.setdefault(value.get('instrument_key',value['code']), value)
    if len(securities) > MAX_SECURITIES:
        raise Invalid(f'事件研究每份计划最多覆盖 {MAX_SECURITIES} 只证券，请缩小范围或关闭事件候选')
    values=[securities[code] for code in sorted(securities)]
    if not allow_partial:assert_supported(values)
    supported=[s for s in values if s.get('attributes',{}).get('asset_type')!='fund']
    if allow_partial and not supported:assert_supported(values)
    return supported if allow_partial else values


def collect(service, securities):
    assert_supported(securities)
    if service.event_source is None:
        raise Invalid('策略新闻来源尚未装配，未将来源缺失当作无新闻')
    if not securities or len(securities) > MAX_SECURITIES:
        raise Invalid('策略新闻采集范围为空或超出上限')
    try:
        events = service.event_source([dict(s) for s in securities])
    except Exception as exc:
        raise Invalid('策略新闻来源读取失败，本次未生成候选；保留旧记录') from exc
    if not isinstance(events, list) or len(events) > 100:
        raise Invalid('策略新闻来源返回无效或超过 100 条，本次未生成候选')
    allowed = {s['code'] for s in securities}
    for event in events:
        if not isinstance(event, dict) or not isinstance(event.get('securities'), list):
            raise Invalid('策略新闻来源缺少证券绑定')
        if any(not isinstance(s, dict) or s.get('code') not in allowed for s in event['securities']):
            raise Invalid('策略新闻来源返回授权范围之外的证券，未生成候选')
    # Bind source code references to the already authorized complete snapshots.
    from .validation import definition
    for event in events:
        value=definition({'name':'事件范围','kind':'momentum','params':{},'direction':'其他','rationale':'范围校验',
            'securities':[{'code':s['code'],'name':s.get('name','来源证券'),**({'security':{k:s[k] for k in ('entity_id','instrument_key','identity_version')}} if s.get('instrument_key') else {})} for s in event['securities']]},bindings=securities)
        event['securities']=value['securities']
    return events


def assert_supported(securities):
    if any(s.get('attributes',{}).get('asset_type')=='fund' for s in securities):
        raise Invalid('ETF事件候选未就绪：管理人/交易所来源的对象绑定、发布时间/生效时间、原文与覆盖及使用边界尚未核验；关键词新闻不能替代正式披露。请关闭事件候选或单独选择A股计划')


def gaps(docs,policy):
    out=[]
    for sid in policy['strategy_ids']:
        for s in (docs.get('strategies',sid) or {}).get('securities',[]):
            if s.get('attributes',{}).get('asset_type')=='fund':
                out.append({'strategy_id':sid,'instrument_key':s['instrument_key'],'status':'unavailable',
                    'reason':'ETF事件对象、时间、原文、覆盖与使用边界未核验；未调用关键词新闻'})
    return out
