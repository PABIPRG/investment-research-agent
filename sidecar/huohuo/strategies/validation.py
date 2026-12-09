"""策略输入边界；模型不提供身份、收益、验证结论或正式状态。"""
from datetime import date
from ..contracts import Invalid, text
from ..investment.service import ticker
from copy import deepcopy
from ..research_entities.security_identity import normalize
from ..research_entities.extractor import Gazetteer
from ..execution import Conflict
from .legacy import genome
from ..execution import digest

RULES = {
 'ma_cross':{'fast':(5,2,30),'slow':(20,5,120)},
 'momentum':{'n':(10,2,120)}, 'breakout':{'n':(20,5,120)},
 'rsi_reversal':{'n':(14,2,60),'oversold':(30,5,45),'overbought':(70,55,95)},
 'bollinger':{'n':(20,5,120),'k':(2.,.5,4.)},
 'volume_breakout':{'n':(20,5,120),'vol_mult':(1.5,1.,5.)},
}
ACTIONS={'create','backtest','shadow','evolve','apply','retire','delete','schedule','accept_suggestion','signal_policy'}
def exact(value,required,optional=()):
    if not isinstance(value,dict) or set(value)-set(required)-set(optional) or set(required)-set(value):
        raise Invalid('请求缺少字段或包含未允许字段')
def identifier(value):
    import re
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}',value):raise Invalid('策略标识无效')
    return value

VERSIONS = {'definition_version':2, 'rule_semantics_version':'six-rules-v1',
            'engine_version':'strategy-date-aligned-v2', 'cost_model_version':'single-side-bps-v1',
            'data_contract_version':'exchange-daily-v2'}
RULE_SEMANTICS = {
 'ma_cross':'快均线严格大于慢均线持多；相等/预热空仓',
 'momentum':'收盘严格大于n根前收盘持多；相等/预热空仓',
 'rsi_reversal':'Wilder RSI低于超卖线持多，其余含中间区间空仓；超买线不改变中间区间行为',
 'breakout':'收盘突破前n根最高价买入，跌破前n根最低价退出；中间/相等保持；窗口shift(1)',
 'bollinger':'收盘低于均线减k倍样本标准差(ddof=1)买入，高于均线退出；中间/相等保持',
 'volume_breakout':'前n根上轨突破且量严格大于前n根均量乘倍数买入，跌下轨退出；中间保持；量单位须核验',
}

def security_binding(item, *, saved=None):
    from ..research_entities.security_search import cached_name
    exact(item,('code','name'),('security',))
    code=item['code']; text(item['name'],'证券名称',80)
    ref=item.get('security')
    if ref is not None:
        exact(ref,('entity_id','instrument_key','identity_version'))
        row=cached_name(code,entity_id=ref['entity_id'],instrument_key=ref['instrument_key'])
        if not row and saved:
            from ..research_entities.security_identity import binding_version
            # An approved strategy snapshot already has strategy-purpose qualification.
            # An investment snapshot never reaches this path. Fresh observed changes still conflict.
            if binding_version(saved)!=saved.get('identity_version') or not saved.get('source_evidence'):raise Conflict('已保存策略身份快照无效，请重新确认')
            row={**deepcopy(saved),'kind':saved['attributes'].get('asset_type')}
        if not row:raise Invalid('证券身份不可用或已过期，请重新搜索选择')
        if any(row.get(k)!=ref[k] for k in ref):raise Conflict('证券身份版本已变化，请重新搜索并预览')
    else:
        row=cached_name(code)
        if not row:
            # Only the existing trusted A-share directory may resolve old code/name commands.
            base=next((e for e in Gazetteer().entities if e.entity_type_code=='ENTITY_01_01'
                       and e.identifiers.get('security_code')==code),None)
            if base:
                rows=normalize([{'code':code,'name':base.canonical_name,'kind':'stock',
                                 'exchange':base.identifiers.get('exchange')}])
                row=rows[0] | {'source_evidence':[{'provider':'existing_gazetteer'}]} if rows else None
        if not row or row.get('kind')!='stock':raise Invalid('请搜索并选择已核实证券；代码格式和名称不能授予策略资格')
    attrs=row.get('attributes',{}); ids=row.get('identifiers',{})
    if (row.get('kind') not in ('stock','fund') or ids.get('exchange') not in ('SSE','SZSE')
        or ids.get('security_code',ids.get('fund_code'))!=code
        or row.get('instrument_key')!=ids['exchange']+':'+code
        or attrs.get('currency')!='CNY' or attrs.get('identity_status')!='verified'):
        raise Invalid('本轮仅支持可信沪深A股与股票ETF身份；指数不可持仓')
    if row['kind']=='fund' and (attrs.get('fund_structure')!='etf' or attrs.get('underlying_asset_class')!='equity'):
        raise Invalid('本轮基金策略仅支持已核实的股票型ETF；结构与资产类别须分别确认')
    return {'code':code,'name':row['name'],**{k:deepcopy(row[k]) for k in
            ('entity_id','instrument_key','identity_version','identifiers','attributes','source_evidence')}}

def check_identities(securities, *, allow_saved=False):
    for item in securities:
        ref={k:item[k] for k in ('entity_id','instrument_key','identity_version')}
        current=security_binding({'code':item['code'],'name':item['name'],**({} if item.get('source_evidence')==[{'provider':'existing_gazetteer'}] else {'security':ref})},saved=item if allow_saved else None)
        if current['identity_version']!=item['identity_version']:raise Conflict('证券身份已变化，请重新预览')

def _fixed_definition(payload, *, bindings=None):
    exact(payload,('name','kind','params','securities','rationale','direction'),('source_evidence_ids',))
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    kind=payload['kind']
    if kind not in RULES or payload['direction'] not in ('利好','利空','其他'):raise Invalid('不支持的规则或研究方向；本版本只模拟做多')
    params=payload['params'];rules=RULES[kind]
    if not isinstance(params,dict):raise Invalid('规则参数必须是对象')
    unsupported=set(params)-set(rules)
    if unsupported:raise Invalid(f'{kind} 不支持参数 {"、".join(sorted(unsupported))}；可用参数：{"、".join(rules)}')
    normalized={}
    for key,(default,low,high) in rules.items():
        v=params.get(key,default)
        if type(v) not in (int,float) or not low<=v<=high or (isinstance(default,int) and int(v)!=v):raise Invalid('规则参数超出允许范围')
        normalized[key]=int(v) if isinstance(default,int) else float(v)
    if kind=='ma_cross' and normalized['fast']>=normalized['slow']:raise Invalid('快均线必须短于慢均线')
    securities=payload['securities']
    if not isinstance(securities,list) or not 1<=len(securities)<=3:raise Invalid('固定篮子策略限 1–3 只沪深A股或股票型ETF')
    if bindings is None:
        securities=[security_binding(s) for s in securities]
    else:
        # Internal derivation only: models may select codes within an authoritative scope.
        # Never accept model identity fields or reconstruct a market from the code.
        resolved=[]
        for item in securities:
            exact(item,('code','name'),('security',))
            matches=[]
            for b in bindings:
                if b['code']==item['code'] and (not item.get('security') or all(b.get(k)==v for k,v in item['security'].items())) and b not in matches:matches.append(b)
            if len(matches)!=1:raise Invalid('派生证券超出已授权范围或身份存在歧义')
            b=matches[0]
            if b.get('instrument_key'):
                check_identities([b],allow_saved=True);resolved.append(deepcopy(b))
            else:
                resolved.append(security_binding({'code':b['code'],'name':b['name']}))
        securities=resolved
    if len({s['instrument_key'] for s in securities})!=len(securities):raise Invalid('证券不能重复')
    securities=sorted(securities,key=lambda s:s['instrument_key'])
    semantic={**VERSIONS,'kind':kind,'params':normalized,'symbols':[s['code'] for s in securities],
              'instruments':[s['instrument_key'] for s in securities],'direction':payload['direction']}
    evidence=payload.get('source_evidence_ids',[])
    if not isinstance(evidence,list) or len(evidence)>5 or len(set(evidence))!=len(evidence):raise Invalid('来源证据最多 5 条，不能重复')
    for value in evidence:text(value,'来源证据',200)
    return {'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],'name':name,'rationale':payload['rationale'],
            'rule_semantics':RULE_SEMANTICS[kind],'securities':securities,'gene':genome.gene_for(kind,normalized,semantic['symbols'],payload['direction'])}

def validate(action,payload,today):
    if action not in ACTIONS:raise Invalid('不支持的策略操作')
    if action=='schedule':
        from .schedule import validate_policy
        return validate_policy(payload)
    if action=='accept_suggestion':
        exact(payload,('suggestion_id',));text(payload['suggestion_id'],'候选建议',100)
        return payload.copy()
    if action=='signal_policy':
        exact(payload,('strategy_id','revision','paper_trade','signal_notifications',
                       'evolution_notifications','auto_apply_evolution'))
        identifier(payload['strategy_id'])
        if type(payload['revision']) is not int or payload['revision']<1:raise Invalid('策略版本无效')
        if (type(payload['paper_trade']) is not bool or type(payload['signal_notifications']) is not bool
                or type(payload['evolution_notifications']) is not bool
                or type(payload['auto_apply_evolution']) is not bool):
            raise Invalid('策略执行开关无效')
        if payload['signal_notifications'] and not payload['paper_trade']:
            raise Invalid('开启买卖通知前必须先开启策略虚拟持仓')
        if payload['auto_apply_evolution'] and not payload['evolution_notifications']:
            raise Invalid('自动应用自进化前必须开启自进化结果通知')
        return payload.copy()
    if action=='create':return definition(payload)
    if action in ('evolve','apply') and isinstance(payload,dict) and payload.get('scope')=='pool':
        exact(payload,('scope','state_version'),('preview_token',) if action=='apply' else ())
        text(payload['state_version'],'策略池版本',100)
        if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
        return payload.copy()
    optional=('start_date','end_date','costs') if action=='backtest' else ('preview_token',) if action=='apply' else ()
    exact(payload,('strategy_id','revision'),optional)
    identifier(payload['strategy_id'])
    if type(payload['revision']) is not int or payload['revision']<1:raise Invalid('策略版本无效')
    if action=='backtest':
        try:start,end=date.fromisoformat(payload['start_date']),date.fromisoformat(payload['end_date'])
        except (ValueError,TypeError,KeyError):raise Invalid('请填写有效的回测起止日期') from None
        if not 40<=(end-start).days<=1095 or end>today:raise Invalid('回测范围须为 40–1095 天，不能包含未来日期')
    if action=='backtest' and 'costs' in payload:
        from .calculations import cost_assumption
        payload={**payload,'costs':cost_assumption(payload['costs'])}
    if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
    return payload.copy()


def check_scope(docs, strategy_id=None):
    values=[docs.get('strategies',strategy_id)] if strategy_id else docs.all('strategies').values()
    for value in values:
        if value and value.get('definition_version')==2:
            if any(value.get(k)!=v for k,v in VERSIONS.items()):raise Conflict('策略版本不受支持，不能静默替换')
            check_identities(value['securities'],allow_saved=True)


FIXED_SECURITIES=3
POOL_SECURITIES=20
def _pool_definition(payload):
    exact(payload,('name','kind','params','securities','rationale','direction'),
          ('source_evidence_ids','paper_trade','signal_notifications','evolution_notifications',
           'auto_apply_evolution','asset_pool'))
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    kind=payload['kind']
    if kind not in RULES or payload['direction'] not in ('利好','利空','其他'):raise Invalid('不支持的规则或研究方向；本版本只模拟做多')
    params=payload['params'];rules=RULES[kind]
    if not isinstance(params,dict):raise Invalid('规则参数必须是对象')
    unsupported=set(params)-set(rules)
    if unsupported:
        allowed='、'.join(rules)
        raise Invalid(f'{kind} 不支持参数 {"、".join(sorted(unsupported))}；可用参数：{allowed}')
    normalized={}
    for key,(default,low,high) in rules.items():
        v=params.get(key,default)
        if type(v) not in (int,float) or not low<=v<=high or (isinstance(default,int) and int(v)!=v):raise Invalid('规则参数超出允许范围')
        normalized[key]=int(v) if isinstance(default,int) else float(v)
    if kind=='ma_cross' and normalized['fast']>=normalized['slow']:raise Invalid('快均线必须短于慢均线')
    asset_pool=payload.get('asset_pool')
    if asset_pool is not None:
        exact(asset_pool,('top_n','rebalance_days','ranking_days','weighting'))
        if asset_pool['weighting']!='equal':raise Invalid('动态资产池当前只支持等权')
        for key,low,high in [('top_n',1,10),('rebalance_days',1,60),('ranking_days',2,120)]:
            if type(asset_pool[key]) is not int or not low<=asset_pool[key]<=high:
                raise Invalid('动态资产池参数超出允许范围')
        asset_pool={**asset_pool}
    securities=payload['securities']
    maximum=POOL_SECURITIES if asset_pool is not None else FIXED_SECURITIES
    minimum=2 if asset_pool is not None else 1
    if not isinstance(securities,list) or not minimum<=len(securities)<=maximum:
        if asset_pool is not None:raise Invalid('动态资产池需选择 2–20 只沪深 A 股')
        raise Invalid('固定篮子策略限 1–3 只沪深 A 股')
    for s in securities:
        exact(s,('code','name'));ticker(s['code']);text(s['name'],'证券名称',80)
    if len({s['code'] for s in securities})!=len(securities):raise Invalid('证券不能重复')
    securities=sorted(securities,key=lambda s:s['code'])
    if asset_pool is not None and asset_pool['top_n']>len(securities):
        raise Invalid('资产池持仓数不能超过候选证券数量')
    semantic={'kind':kind,'params':normalized,'symbols':[s['code'] for s in securities],'direction':payload['direction']}
    if asset_pool is not None:semantic['asset_pool']=asset_pool
    evidence=payload.get('source_evidence_ids',[])
    if not isinstance(evidence,list) or len(evidence)>5 or len(set(evidence))!=len(evidence):raise Invalid('来源证据最多 5 条，不能重复')
    for value in evidence:text(value,'来源证据',200)
    for key in ('paper_trade','signal_notifications','evolution_notifications','auto_apply_evolution'):
        if key in payload and type(payload[key]) is not bool:raise Invalid('策略执行开关无效')
    return {'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],'name':name,'rationale':payload['rationale'],
            'securities':securities,**({'asset_pool':asset_pool} if asset_pool is not None else {}),
            'gene':genome.gene_for(kind,normalized,semantic['symbols'],payload['direction'],asset_pool=asset_pool),
            'execution_policy':{'paper_trade':payload.get('paper_trade',True) is True,
                                'signal_notifications':payload.get('signal_notifications',True) is True,
                                'evolution_notifications':payload.get('evolution_notifications',True) is True,
                                'auto_apply_evolution':payload.get('auto_apply_evolution',True) is True}}


def definition(payload, *, bindings=None):
    policy_keys=('paper_trade','signal_notifications','evolution_notifications','auto_apply_evolution')
    for key in policy_keys:
        if key in payload and type(payload[key]) is not bool:raise Invalid('策略执行开关无效')
    if payload.get('asset_pool') is not None:
        from ..investment.instruments import instrument
        selected=[]
        for item in payload.get('securities',[]):
            exact(item,('code','name'),('security',))
            if instrument(item['code'])['asset_type']!='stock':raise Invalid('动态资产池仅支持沪深A股；ETF请使用固定篮子')
            if item.get('security'):
                bound=security_binding(item)
                if bound['attributes']['asset_type']!='stock':raise Invalid('动态资产池仅支持沪深A股')
            if bindings is not None and item['code'] not in {b['code'] for b in bindings}:raise Invalid('派生证券超出已授权范围')
            selected.append({'code':item['code'],'name':item['name']})
        value=_pool_definition({**payload,'securities':selected})
    else:
        value=_fixed_definition({k:v for k,v in payload.items() if k not in (*policy_keys,'asset_pool')},bindings=bindings)
    value['execution_policy']={key:payload.get(key,True) is True for key in policy_keys}
    return value
