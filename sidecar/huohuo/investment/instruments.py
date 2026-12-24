"""投资台账的代码格式与单位；不把用户录入声称为交易所目录核验。"""
import json
import re
from functools import lru_cache
from pathlib import Path
from ..contracts import Invalid
from . import listed

@lru_cache(maxsize=1)
def known_funds():
    raw=json.loads((Path(__file__).parents[1]/'research_entities/resources/gazetteers.json').read_text(encoding='utf-8'))
    # 与已有研究目录复用身份；资源包含多类实体，按字段而非数组位置选择。
    result={}
    def walk(value):
        if isinstance(value,dict):
            code=value.get('identifiers',{}).get('fund_code')
            if code and value.get('entity_type_code')=='ENTITY_01_02':result[code]=value['entity_id']
            for v in value.values():walk(v)
        elif isinstance(value,list):
            for v in value:walk(v)
    walk(raw)
    return result

def instrument(code):
    if not isinstance(code,str):raise Invalid('请填写六位沪深股票或场内基金代码')
    if re.fullmatch(r'(600|601|603|605|688|689|000|001|002|003|300|301)\d{3}',code):
        return {'entity_id':'SEC:CN:A:'+code,'asset_type':'stock','exchange':'SSE' if code.startswith('6') else 'SZSE','quantity_unit':'股'}
    # 支持既有目录使用的沪深场内基金代码族；格式合法不代表证券已存在。
    if re.fullmatch(r'(5[01268]\d{4}|15[9]\d{3})',code):
        return {'entity_id':known_funds().get(code,'FUND:CN:'+code),'asset_type':'fund','exchange':'SSE' if code.startswith('5') else 'SZSE','quantity_unit':'份'}
    raise Invalid('暂仅支持六位沪深 A 股及场内基金代码；请核对具体证券')

def identity(code):return instrument(code)['entity_id']
IDENTITY_ATTRIBUTES = {'asset_type','fund_type','fund_structure','underlying_asset_class',
                       'exposure_scope','management_style','currency','quantity_unit','listing_status'}

def annotate(row, binding=None):
    if not binding:
        legacy = instrument(row['ticker'])
        return {**row, **legacy, 'asset_type': 'unknown', 'identity_status': 'format_valid',
                'instrument_key': None, 'currency': 'unknown'}
    keys = IDENTITY_ATTRIBUTES
    if listed.venue(binding) in listed.MARKETS:
        keys = keys | {'security_id', 'issuer_id', 'counter_codes', 'previous_code', 'code_valid_from', 'board'}
    return {**row, **{k:v for k,v in binding['attributes'].items() if k in keys}, 'entity_id': binding['entity_id'],
            'instrument_key': binding['instrument_key'], 'identity_version': binding['identity_version'],
            'identifiers': binding['identifiers'], 'source_evidence': binding['source_evidence'],
            'exchange': binding['identifiers']['exchange'], 'identity_status': 'verified'}


def resolve_binding(document, code, reference=None, *, removal=False):
    """选择引用仅定位服务端缓存；客户端名称/类型/交易所不能授予可信身份。"""
    from ..research_entities.security_search import cached_name
    from ..execution import Conflict
    from copy import deepcopy
    if not isinstance(code, str):
        raise Invalid('请选择证券')
    saved = document.get('security_bindings', {}).get(code)
    if reference is None:
        return deepcopy(saved)
    if not isinstance(reference, dict) or set(reference) != {'entity_id', 'instrument_key', 'identity_version'}:
        raise Invalid('请选择完整证券身份；名称和类型不能代替来源核实')
    if (saved and (removal or listed.venue(saved) not in listed.MARKETS)
            and all(saved.get(k) == reference[k] for k in reference)):
        return deepcopy(saved)
    candidate = cached_name(code, entity_id=reference['entity_id'], instrument_key=reference['instrument_key'])
    if (not candidate or candidate.get('kind') not in ('stock', 'fund')
            or not candidate.get('instrument_key') or candidate['instrument_key'] != reference['instrument_key']
            or candidate['identifiers'].get('exchange') not in ('SSE', 'SZSE', *listed.MARKETS)):
        raise Invalid('证券身份不可用或已过期，请重新搜索选择；指数不能录入投资事实')
    if candidate['identity_version'] != reference['identity_version']:
        raise Conflict('证券身份版本已变化，请重新搜索并预览')
    if saved and (saved['instrument_key'] != candidate['instrument_key'] or saved['entity_id'] != candidate['entity_id']):
        raise Conflict('证券身份与已保存记录冲突，请先核对原记录')
    if listed.venue(candidate) in listed.MARKETS:
        listed.check_listing(candidate, code)
        if saved and any(saved['attributes'].get(k) != candidate['attributes'].get(k)
                         for k in ('security_id', 'isin', 'currency', 'previous_code')):
            raise Conflict('该代码对应的证券身份已变化，请先核对原记录')
    return {k: deepcopy(candidate[k]) for k in
            ('entity_id', 'instrument_key', 'identity_version', 'identifiers', 'attributes', 'source_evidence')}
