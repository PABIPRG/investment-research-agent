"""策略输入边界；模型不提供身份、收益、验证结论或正式状态。"""
from datetime import date
from ..contracts import Invalid, text
from ..investment.service import ticker
from .legacy import genome
from ..execution import digest

RULES = {
 'ma_cross':{'fast':(5,2,30),'slow':(20,5,120)},
 'momentum':{'n':(10,2,120)}, 'breakout':{'n':(20,5,120)},
 'rsi_reversal':{'n':(14,2,60),'oversold':(30,5,45),'overbought':(70,55,95)},
 'bollinger':{'n':(20,5,120),'k':(2.,.5,4.)},
 'volume_breakout':{'n':(20,5,120),'vol_mult':(1.5,1.,5.)},
}
ACTIONS={'create','backtest','shadow','evolve','apply','retire','schedule','accept_suggestion'}
def exact(value,required,optional=()):
    if not isinstance(value,dict) or set(value)-set(required)-set(optional) or set(required)-set(value):
        raise Invalid('请求缺少字段或包含未允许字段')
def identifier(value):
    import re
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}',value):raise Invalid('策略标识无效')
    return value

def definition(payload):
    exact(payload,('name','kind','params','securities','rationale','direction'),('source_evidence_ids','rule','universe'))
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    kind=payload['kind']
    if (kind not in RULES and kind!='composable') or payload['direction'] not in ('利好','利空','其他'):raise Invalid('不支持的规则或研究方向；本版本只模拟做多')
    params=payload['params']
    rule=None
    if kind=='composable':
        if 'rule' not in payload:raise Invalid('可组合策略缺少结构化规则')
        from .composable import normalize_rule,describe
        rule,normalized=normalize_rule(payload['rule'],params)
    else:
        if 'rule' in payload:raise Invalid('固定模板策略不能同时提交组合规则')
        rules=RULES[kind]
        if not isinstance(params,dict) or set(params)-set(rules):raise Invalid('规则参数无效')
        normalized={}
        for key,(default,low,high) in rules.items():
            v=params.get(key,default)
            if type(v) not in (int,float) or not low<=v<=high or (isinstance(default,int) and int(v)!=v):raise Invalid('规则参数超出允许范围')
            normalized[key]=int(v) if isinstance(default,int) else float(v)
        if kind=='ma_cross' and normalized['fast']>=normalized['slow']:raise Invalid('快均线必须短于慢均线')
    securities=payload['securities']
    limit=300 if kind=='composable' else 3
    if not isinstance(securities,list) or not 1<=len(securities)<=limit:raise Invalid(f"每项策略限 1–{limit} 只沪深 A 股")
    for s in securities:
        exact(s,('code','name'));ticker(s['code']);text(s['name'],'证券名称',80)
    if len({s['code'] for s in securities})!=len(securities):raise Invalid('证券不能重复')
    securities=sorted(securities,key=lambda s:s['code'])
    semantic={'kind':kind,'params':normalized,'symbols':[s['code'] for s in securities],'direction':payload['direction']}
    if rule is not None:semantic['rule']=rule
    universe=payload.get('universe')
    if universe is not None:
        required=('query','canonical_name','universe_id','source','source_url','as_of','fetched_at','snapshot_kind',
            'historical_backtest','future_shadow','member_count','source_member_count','excluded_members',
            'members_sha256','notice')
        if not isinstance(universe,dict) or set(universe)-set(required)-( {'valid_from','valid_to'} if universe.get('historical_backtest') is True else set() ):
            raise Invalid('板块标的池证据字段无效')
        for key in ('query','canonical_name','universe_id','source','source_url','as_of','fetched_at','snapshot_kind','notice'):
            text(universe.get(key),'板块标的池证据',300)
        if type(universe['historical_backtest']) is not bool or type(universe['future_shadow']) is not bool:raise Invalid('板块标的池能力字段无效')
        if type(universe['member_count']) is not int or universe['member_count']!=len(securities):raise Invalid('板块成员数与证券清单不一致')
        if type(universe['source_member_count']) is not int or universe['source_member_count']!=universe['member_count']+len(universe['excluded_members']):raise Invalid('板块来源成员数与纳入/排除清单不一致')
        if not isinstance(universe['excluded_members'],list) or len(universe['excluded_members'])>300:raise Invalid('板块排除成员清单无效')
        for item in universe['excluded_members']:
            exact(item,('code','name','reason'));text(item['code'],'排除证券代码',20);text(item['name'],'排除证券名称',80);text(item['reason'],'排除原因',120)
        if universe['members_sha256']!=digest([{'code':s['code'],'name':s['name']} for s in securities]):raise Invalid('板块成员清单与解析证据不一致')
        if universe['historical_backtest']:
            date.fromisoformat(universe.get('valid_from'));date.fromisoformat(universe.get('valid_to'))
            if universe['valid_from']>universe['valid_to']:raise Invalid('板块有效区间无效')
        semantic['universe']={key:universe[key] for key in ('universe_id','as_of','snapshot_kind','members_sha256')}
    evidence=payload.get('source_evidence_ids',[])
    if not isinstance(evidence,list) or len(evidence)>5 or len(set(evidence))!=len(evidence):raise Invalid('来源证据最多 5 条，不能重复')
    for value in evidence:text(value,'来源证据',200)
    result={'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],'name':name,'rationale':payload['rationale'],
            'securities':securities,'gene':genome.gene_for(kind,normalized,semantic['symbols'],payload['direction'])}
    if universe is not None:result['universe']=universe
    if rule is not None:result['rule_description']=describe(result)
    return result

def validate(action,payload,today):
    if action not in ACTIONS:raise Invalid('不支持的策略操作')
    if action=='schedule':
        from .schedule import validate_policy
        return validate_policy(payload)
    if action=='accept_suggestion':
        exact(payload,('suggestion_id',));text(payload['suggestion_id'],'候选建议',100)
        return payload.copy()
    if action=='create':return definition(payload)
    if action in ('evolve','apply') and isinstance(payload,dict) and payload.get('scope')=='pool':
        exact(payload,('scope','state_version'),('preview_token',) if action=='apply' else ())
        text(payload['state_version'],'策略池版本',100)
        if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
        return payload.copy()
    optional=('start_date','end_date') if action=='backtest' else ('preview_token',) if action=='apply' else ()
    exact(payload,('strategy_id','revision'),optional)
    identifier(payload['strategy_id'])
    if type(payload['revision']) is not int or payload['revision']<1:raise Invalid('策略版本无效')
    if action=='backtest':
        try:start,end=date.fromisoformat(payload['start_date']),date.fromisoformat(payload['end_date'])
        except (ValueError,TypeError,KeyError):raise Invalid('请填写有效的回测起止日期') from None
        if not 0<=(end-start).days<=1095 or end>today:raise Invalid('回测范围须为 0–1095 天，不能包含未来日期')
        # 固定模板保留原有下限；可组合日线由计算层检查实际 K 线数量和指标预热。
    if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
    return payload.copy()
