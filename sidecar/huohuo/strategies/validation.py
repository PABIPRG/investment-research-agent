"""策略输入边界；模型不提供身份、收益、验证结论或正式状态。"""
from datetime import date
import re
from ..contracts import Invalid, text
from ..investment.service import ticker
from copy import deepcopy
from ..research_entities.security_identity import normalize
from ..research_entities.extractor import Gazetteer
from ..execution import Conflict
from .legacy import genome
from ..execution import digest
from .plugins.contracts import ParamsInvalidError
from .plugins.manifest import validate_params

RULES = {
 'ma_cross':{'fast':(5,2,30),'slow':(20,5,120)},
 'momentum':{'n':(10,2,120)}, 'breakout':{'n':(20,5,120)},
 'rsi_reversal':{'n':(14,2,60),'oversold':(30,5,45),'overbought':(70,55,95)},
 'bollinger':{'n':(20,5,120),'k':(2.,.5,4.)},
 'volume_breakout':{'n':(20,5,120),'vol_mult':(1.5,1.,5.)},
}
ACTIONS={'create','backtest','shadow','evolve','apply','retire','delete','schedule','accept_suggestion','signal_policy'}


def _safe_field(key):
    # Unrecognized JSON keys may include arbitrary text, secrets or line breaks.
    if isinstance(key, str) and re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]{0,31}", key):
        return key
    return "（非法字段名）"


def exact(value, required, optional=(), *, path=None):
    """Only name fields in user-editable payloads, never echo the submitted values."""
    if not isinstance(value, dict):
        if path:
            raise Invalid(f"{path} 必须是对象")
        raise Invalid('请求缺少字段或包含未允许字段')
    missing = [key for key in required if key not in value]
    extra = [key for key in value if key not in required and key not in optional]
    if not missing and not extra:
        return
    if not path:
        raise Invalid('请求缺少字段或包含未允许字段')
    problems = []
    if missing:
        problems.append("缺少必填字段 " + "、".join(f"{path}.{key}" for key in missing))
    if extra:
        names = [f"{path}.{_safe_field(key)}" for key in extra[:3]]
        problems.append("请移除未允许字段 " + "、".join(names))
    raise Invalid("；".join(problems))


def identifier(value):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}',value):raise Invalid('策略标识无效')
    return value

VERSIONS = {'definition_version':2, 'rule_semantics_version':'six-rules-v1',
            'engine_version':'strategy-date-aligned-v2', 'cost_model_version':'single-side-bps-v1',
            'data_contract_version':'exchange-daily-v2'}
# Tier 1 声明式插件的规则语义版本：规则语义由插件包内容决定，不再等价于 six-rules-v1。
TIER1_RULE_SEMANTICS_VERSION = 'tier1-declarative-v1'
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
    exact(item,('code','name'),('security',),path='payload.securities[]')
    code=item['code']; text(item['name'],'证券名称',80)
    ref=item.get('security')
    if ref is not None:
        exact(ref,('entity_id','instrument_key','identity_version'),path='payload.securities[].security')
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

def check_selection(strategy, *, allow_saved=True):
    # Board members are verified together by membership_inputs against the sealed list.
    if not strategy: return
    items = strategy.get('securities') or []
    if strategy.get('definition_version') == 2:
        check_identities(items, allow_saved=allow_saved)
    elif strategy.get('kind') == 'composable' and not strategy.get('universe'):
        check_identities([s for s in items if 'identity_version' in s], allow_saved=allow_saved)


def _resolve_fixed_securities(securities, *, bindings=None):
    if not isinstance(securities,list) or not 1<=len(securities)<=3:raise Invalid('固定篮子策略限 1–3 只沪深A股或股票型ETF')
    if bindings is None:
        resolved=[security_binding(s) for s in securities]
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
    if len({s['instrument_key'] for s in resolved})!=len(resolved):raise Invalid('证券不能重复')
    return sorted(resolved,key=lambda s:s['instrument_key'])

def _plugin_definition(payload, plugin_manifest, *, bindings=None):
    """Tier 1 声明式插件：参数按 params_schema 校验，规则语义按包内容指纹冻结。"""
    payload=dict(payload)
    declared=payload.pop('plugin',None)
    if declared is not None and (not isinstance(declared,dict) or declared.get('package_id')!=plugin_manifest['package_id']):
        raise Invalid('所选策略包与解析结果不一致')
    if 'kind' in payload:raise Invalid('插件策略的规则由策略包决定，无需提供 kind')
    exact(payload,('name','params','securities','rationale','direction'),('source_evidence_ids',),path='payload')
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    if payload['direction'] not in ('利好','利空','其他'):raise Invalid('不支持的研究方向；本版本只模拟做多')
    try:
        normalized=validate_params(plugin_manifest.get('params_schema') or {},payload['params'])
    except ParamsInvalidError as exc:
        raise Invalid(f'策略包参数无效：{exc.message}') from None
    securities=_resolve_fixed_securities(payload['securities'],bindings=bindings)
    classes=plugin_manifest.get('supported_asset_classes') or []
    if classes and 'cn_equity_etf' not in classes and any((s.get('attributes') or {}).get('asset_type')=='fund' for s in securities):
        raise Invalid('所选策略包仅支持沪深A股，不能用于ETF')
    plugin_ref={'package_id':plugin_manifest['package_id'],'version':plugin_manifest['version'],
                'tier':plugin_manifest['tier'],'checksum_sha256':plugin_manifest['checksum_sha256']}
    semantic={**VERSIONS,'rule_semantics_version':TIER1_RULE_SEMANTICS_VERSION,
              'kind':'plugin:'+plugin_ref['package_id'],'plugin_ref':plugin_ref,
              'params':normalized,'symbols':[s['code'] for s in securities],
              'instruments':[s['instrument_key'] for s in securities],'direction':payload['direction']}
    evidence=payload.get('source_evidence_ids',[])
    if not isinstance(evidence,list) or len(evidence)>5 or len(set(evidence))!=len(evidence):raise Invalid('来源证据最多 5 条，不能重复')
    for value in evidence:text(value,'来源证据',200)
    return {'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],
            'name':name,'rationale':payload['rationale'],'plugin_display_name':plugin_manifest['display_name'],
            'requires_volume_verified':bool((plugin_manifest.get('data_requirements') or {}).get('requires_volume_verified')),
            'rule_semantics':plugin_manifest['summary'],'securities':securities,
            'gene':{'kind':semantic['kind'],'params':normalized,'symbols':semantic['symbols'],
                    'direction':payload['direction'],'plugin_ref':plugin_ref}}

def _composable_definition(payload, *, bindings=None):
    """可组合规则沿用有界表达式与原始代码边界，不伪装成六模板或策略插件。"""
    exact(payload,('name','kind','params','securities','rationale','direction','rule'),('source_evidence_ids','universe'),path='payload')
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    if payload['direction'] not in ('利好','利空','其他'):raise Invalid('不支持的研究方向；本版本只模拟做多')
    from .composable import normalize_rule,describe
    rule,normalized=normalize_rule(payload['rule'],payload['params'])
    securities=payload['securities']
    if not isinstance(securities,list) or not 1<=len(securities)<=300:raise Invalid('每项组合策略限 1–300 只沪深 A 股')
    from ..investment.instruments import instrument
    selected=[]
    allowed={b['code'] for b in bindings} if bindings is not None else None
    for index, item in enumerate(securities):
        exact(item,('code','name'),() if 'universe' in payload else ('security',),path=f'payload.securities[{index}]')
        text(item['name'],'证券名称',80)
        if instrument(item['code'])['asset_type']!='stock':raise Invalid('组合条件仅支持沪深 A 股，ETF 请使用固定篮子')
        if allowed is not None and item['code'] not in allowed:raise Invalid('派生证券超出已授权范围')
        if 'security' not in item:
            # Bare codes from old definitions are bound by prepare in a managed instance.
            selected.append(item)
        else:
            bound=security_binding(item)
            if bound['attributes']['asset_type']!='stock':raise Invalid('组合条件仅支持沪深 A 股')
            selected.append(bound)
    securities=selected
    if len({item['code'] for item in securities})!=len(securities):raise Invalid('证券不能重复')
    securities=sorted(securities,key=lambda item:item['code'])
    semantic={'kind':'composable','params':normalized,'symbols':[item['code'] for item in securities],'direction':payload['direction'],'rule':rule}
    universe=payload.get('universe')
    if universe is not None:
        required=('query','canonical_name','universe_id','source','source_url','as_of','fetched_at','snapshot_kind',
            'historical_backtest','future_shadow','member_count','source_member_count','excluded_members',
            'members_sha256','notice')
        if not isinstance(universe,dict) or set(universe)-set(required)-({'valid_from','valid_to'} if universe.get('historical_backtest') is True else set()):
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
            'securities':securities,'gene':genome.gene_for('composable',normalized,semantic['symbols'],payload['direction'])}
    if universe is not None:result['universe']=universe
    result['rule_description']=describe(result)
    return result

def _builtin_parameters(payload):
    """Fixed baskets and dynamic pools share the same six templates."""
    kind = payload['kind']
    if not isinstance(kind, str) or kind not in RULES:
        raise Invalid('payload.kind 不支持该规则，请核对内置规则名或使用 composable')
    if payload['direction'] not in ('利好', '利空', '其他'):
        raise Invalid('payload.direction 仅支持利好、利空、其他，本版本只模拟做多')
    params, rules = payload['params'], RULES[kind]
    if not isinstance(params, dict):
        raise Invalid('payload.params 规则参数必须是对象')
    unsupported = [_safe_field(key) for key in params if key not in rules]
    if unsupported:
        names = '、'.join(sorted(unsupported[:3]))
        raise Invalid(f"{kind} 不支持参数 {names}；可用参数：{'、'.join(rules)}")
    normalized = {}
    for key, (default, low, high) in rules.items():
        value = params.get(key, default)
        integer = isinstance(default, int)
        if (type(value) not in (int, float) or not low <= value <= high
                or (integer and int(value) != value)):
            unit = "整数" if integer else "数值"
            raise Invalid(f"payload.params.{key} 须为 {low}–{high} 的{unit}")
        normalized[key] = int(value) if integer else float(value)
    if kind == 'ma_cross' and normalized['fast'] >= normalized['slow']:
        raise Invalid('快均线必须短于慢均线，payload.params.fast 须小于 slow')
    return normalized


def _fixed_definition(payload, *, bindings=None, plugin_manifest=None):
    if plugin_manifest is not None and not plugin_manifest.get('legacy_kind'):
        return _plugin_definition(payload, plugin_manifest, bindings=bindings)
    if plugin_manifest is not None:
        # 内置 legacy 包：plugin 指向即解析为对应旧规则；产物 ID 与旧路径 100% 一致。
        payload=dict(payload)
        if 'plugin' in payload:
            declared=payload.pop('plugin')
            legacy_kind=plugin_manifest['legacy_kind']
            if not isinstance(declared,dict) or declared.get('package_id')!=plugin_manifest['package_id']:
                raise Invalid('所选策略包与解析结果不一致')
            if 'kind' in payload and payload['kind']!=legacy_kind:raise Invalid('所选策略包与规则不一致；请只保留其一')
            payload['kind']=legacy_kind
    exact(payload,('name','kind','params','securities','rationale','direction'),('source_evidence_ids',),path='payload')
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    kind=payload['kind']
    normalized = _builtin_parameters(payload)
    securities=_resolve_fixed_securities(payload['securities'],bindings=bindings)
    semantic={**VERSIONS,'kind':kind,'params':normalized,'symbols':[s['code'] for s in securities],
              'instruments':[s['instrument_key'] for s in securities],'direction':payload['direction']}
    evidence=payload.get('source_evidence_ids',[])
    if not isinstance(evidence,list) or len(evidence)>5 or len(set(evidence))!=len(evidence):raise Invalid('来源证据最多 5 条，不能重复')
    for value in evidence:text(value,'来源证据',200)
    return {'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],'name':name,'rationale':payload['rationale'],
            'rule_semantics':RULE_SEMANTICS[kind],'securities':securities,'gene':genome.gene_for(kind,normalized,semantic['symbols'],payload['direction'])}

def validate(action,payload,today,*,plugin_manifest=None):
    if not isinstance(action,str) or action not in ACTIONS:raise Invalid('不支持的策略操作 action')
    if not isinstance(payload,dict):raise Invalid('payload 必须是对象')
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
    if action=='create':return definition(payload,plugin_manifest=plugin_manifest)
    if action in ('evolve','apply') and isinstance(payload,dict) and payload.get('scope')=='pool':
        exact(payload,('scope','state_version'),('preview_token',) if action=='apply' else ())
        text(payload['state_version'],'策略池版本',100)
        if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
        return payload.copy()
    required=('strategy_id','revision')
    if action=='backtest':required+=('start_date','end_date')
    if action=='apply':required+=('preview_token',)
    exact(payload,required,('costs',) if action=='backtest' else (),path='payload')
    identifier(payload['strategy_id'])
    if type(payload['revision']) is not int or payload['revision']<1:raise Invalid('策略版本无效')
    if action=='backtest':
        def parse_date(key):
            try:
                return date.fromisoformat(payload[key])
            except (ValueError, TypeError):
                raise Invalid(f'payload.{key} 请填写有效日期 YYYY-MM-DD') from None

        start, end = parse_date('start_date'), parse_date('end_date')
        from ..market.history_window import earliest_start
        if (end-start).days < 40 or start < earliest_start(end) or end > today:
            raise Invalid('回测起止日期至少相差 40 个自然日，最长 7 年，不能包含未来日期')
    if action=='backtest' and 'costs' in payload:
        from .calculations import cost_assumption
        payload={**payload,'costs':cost_assumption(payload['costs'])}
    if action=='apply':text(payload.get('preview_token'),'预案凭证',200)
    return payload.copy()


def membership_issue(band, action, start=None, end=None):
    """The same membership interval governs confirmation, execution and scheduling."""
    if not band:
        return None
    if action == "shadow" and not band.get("future_shadow"):
        return "这是历史时点的固定名单，不能直接用于当前影子跟踪，请另建当前板块策略"
    if action == "backtest":
        if not band.get("historical_backtest"):
            return f"“{band['canonical_name']}”只有 {band['as_of']} 的当前快照，没有历史时点成分，不能用当前名单回测过去"
        if not (start and end and band['valid_from'] <= start <= end <= band['valid_to']):
            return f"该固定成分只对 {band['valid_from']} 至 {band['valid_to']} 有效，请调整回测日期"
    return None


def check_scope(docs, strategy_id=None):
    values=[docs.get('strategies',strategy_id)] if strategy_id else docs.all('strategies').values()
    for value in values:
        if value and value.get('definition_version')==2:
            if value.get('plugin_ref') is not None:
                # 插件策略：除规则语义版本外其余 VERSIONS 字段仍须严格相等。
                if any(value.get(k)!=v for k,v in VERSIONS.items() if k!='rule_semantics_version') \
                        or value.get('rule_semantics_version')!=TIER1_RULE_SEMANTICS_VERSION:
                    raise Conflict('策略版本不受支持，不能静默替换')
            elif any(value.get(k)!=v for k,v in VERSIONS.items()):raise Conflict('策略版本不受支持，不能静默替换')
            check_identities(value['securities'],allow_saved=True)


FIXED_SECURITIES=3
POOL_SECURITIES=20
def _pool_definition(payload):
    exact(payload,('name','kind','params','securities','rationale','direction'),
          ('source_evidence_ids','paper_trade','signal_notifications','evolution_notifications',
           'auto_apply_evolution','asset_pool'),path='payload')
    name=text(payload['name'],'策略名称',100);text(payload['rationale'],'研究假设',1000)
    kind=payload['kind']
    normalized = _builtin_parameters(payload)
    asset_pool=payload.get('asset_pool')
    if asset_pool is not None:
        exact(asset_pool,('top_n','rebalance_days','ranking_days','weighting'),path='payload.asset_pool')
        if asset_pool['weighting']!='equal':raise Invalid('动态资产池当前只支持等权')
        for key,low,high in [('top_n',1,10),('rebalance_days',1,60),('ranking_days',2,120)]:
            if type(asset_pool[key]) is not int or not low<=asset_pool[key]<=high:
                raise Invalid(f'payload.asset_pool.{key} 必须为 {low}–{high} 的整数')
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
        if key in payload and type(payload[key]) is not bool:raise Invalid(f'payload.{key} 必须为布尔值')
    return {'source_evidence_ids':evidence,**semantic,'id':'STR_'+digest(semantic)[:24],'name':name,'rationale':payload['rationale'],
            'securities':securities,**({'asset_pool':asset_pool} if asset_pool is not None else {}),
            'gene':genome.gene_for(kind,normalized,semantic['symbols'],payload['direction'],asset_pool=asset_pool),
            'execution_policy':{'paper_trade':payload.get('paper_trade',True) is True,
                                'signal_notifications':payload.get('signal_notifications',True) is True,
                                'evolution_notifications':payload.get('evolution_notifications',True) is True,
                                'auto_apply_evolution':payload.get('auto_apply_evolution',True) is True}}


def definition(payload, *, bindings=None, plugin_manifest=None):
    policy_keys=('paper_trade','signal_notifications','evolution_notifications','auto_apply_evolution')
    for key in policy_keys:
        if key in payload and type(payload[key]) is not bool:raise Invalid(f'payload.{key} 必须为布尔值')
    if payload.get('kind')=='composable':
        value=_composable_definition({k:v for k,v in payload.items() if k not in policy_keys},bindings=bindings)
        value['execution_policy']={key:payload.get(key,True) is True for key in policy_keys}
        return value
    if plugin_manifest is not None and not plugin_manifest.get('legacy_kind') and payload.get('asset_pool') is not None:
        # Phase 1 Tier 1 插件只走固定篮子；动态资产池仍由内置规则承载。
        raise Invalid('Tier 1 插件策略当前仅支持固定篮子（1–3 只），不支持动态资产池')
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
        value=_fixed_definition({k:v for k,v in payload.items() if k not in (*policy_keys,'asset_pool')},bindings=bindings,plugin_manifest=plugin_manifest)
    value['execution_policy']={key:payload.get(key,True) is True for key in policy_keys}
    return value
