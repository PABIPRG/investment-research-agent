"""Provider records → existing entity identities. No permissions are inferred here."""
import hashlib
import json
import re
from .extractor import Gazetteer
from .market_directory import link_identity
from ..contracts import Invalid, scope as validate_scope


# The same STAR Market designation is often printed with a hyphen by the
# exchange and without one by the suggestion service. Never strip arbitrary
# Latin endings or infer that an instrument is a stock from its display name.
_STAR_NAME = re.compile(r'(.+[\u4e00-\u9fff])-?(UWD|UW|UD|WD|U|W|D)', re.I)


def suggestion_keyword(query):
    match = _STAR_NAME.fullmatch(query)
    return ''.join(match.groups()) if match else query


def stock_aliases(code, name):
    match = _STAR_NAME.fullmatch(name) if code.startswith(('688', '689')) else None
    if not match:
        return []
    base, suffix = match.groups()
    aliases = (base, base + suffix.upper(), base + '-' + suffix.upper(), base + suffix.lower())
    return [alias for alias in aliases if alias != name]


def check_listing(binding, code):
    if not isinstance(binding, dict) or not isinstance(binding.get("identifiers"),dict) or not isinstance(binding.get("attributes"),dict):
        raise Invalid("缺少有效的交易所证券身份")
    meta, ident = binding["attributes"], binding["identifiers"]
    market = ident.get("exchange")
    if (market not in ("BSE","HKEX") or not isinstance(code, str) or meta.get("asset_type") != "stock" or meta.get("identity_status") != "verified"
            or ident.get("security_code") != code or binding.get("instrument_key") != f"{market}:{code}"
            or not any(s.get("market") == market and s.get("status") == "ok"
                       for s in binding.get("source_evidence") or [])):
        raise Invalid("请从有效的交易所名录选择普通股")
    if market == "HKEX":
        if (binding["entity_id"] != "SEC:HK:" + code or not re.fullmatch("[08][0-9]{4}", code)
                or meta.get("currency") != ("CNY" if code[0] == "8" else "HKD")):
            raise Invalid("港股柜台或币种无法核实，请重新选择")
    elif (not re.fullmatch("92[0-9]{4}", code) or binding["entity_id"] != "SEC:CN:A:" + code
          or meta.get("currency") != "CNY" or meta.get("security_id") != binding["entity_id"]):
        raise Invalid("请核对北交所股票代码和人民币币种")


def binding_version(binding):
    """The shared version of the normalized identity, also used for saved-purpose validation."""
    return hashlib.sha256(json.dumps({k:binding[k] for k in
        ('entity_id','identifiers','attributes','instrument_key')},ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def fund_attributes(fund_type=None, structure='unknown', exposure='unknown'):
    value = fund_type or ''
    return {'asset_type': 'fund', 'fund_type': fund_type,
            'fund_structure': structure,
            'underlying_asset_class': 'equity' if '股票' in value else 'bond' if '债券' in value else 'unknown',
            'exposure_scope': 'cross_border' if 'QDII' in value else exposure,
            'management_style': 'passive' if '指数型' in value else 'unknown'}


def normalize(items, *, default_kind='stock'):
    known = Gazetteer().entities
    rows = []
    for item in items:
        code, name = str(item.get('code', '')).strip(), str(item.get('name', '')).strip()
        kind = item.get('kind', default_kind)
        if not name or kind not in ('stock', 'fund', 'index'):
            continue
        exchange = item.get('exchange')
        pattern = (r'[A-Za-z0-9._-]{1,30}' if kind == 'index' else
                   r'[0-9]{5}' if kind == 'stock' and exchange == 'HKEX' else r'[0-9]{6}')
        if not re.fullmatch(pattern, code):
            continue
        type_code, key = {'stock': ('ENTITY_01_01', 'security_code'),
                          'fund': ('ENTITY_01_02', 'fund_code'),
                          'index': ('ENTITY_01_03', 'index_code')}[kind]
        if kind == 'stock' and exchange == 'BSE':
            if not code.startswith('92'): continue
        elif kind == 'stock' and exchange == 'HKEX':
            meta = item.get('attributes', {})
            if meta.get('currency') not in ('HKD','CNY') or not (meta.get('isin') or meta.get('board')): continue
        elif kind == 'stock':
            # Compatibility only for the existing stock directory adapter.
            exchange = exchange or ('SSE' if code.startswith(('600','601','603','605','688','689')) else 'SZSE')
            try:
                validate_scope({'entity_id': 'SEC:CN:A:' + code, 'exchange': exchange, 'operation': 'quote_snapshot'})
            except ValueError:
                continue
        elif exchange not in ('SSE', 'SZSE'):
            exchange = None
        provider = item.get('provider')
        base = next((e for e in known if e.entity_type_code == type_code
                     and e.identifiers.get(key) == code
                     and (not exchange or e.identifiers.get('exchange') == exchange)
                     and (kind != 'index' or not provider or provider in
                          (e.identifiers.get('provider'), e.identifiers.get('exchange')))), None)
        if kind == 'index' and not provider and not base:
            continue
        if kind == 'fund' and not exchange and base:
            exchange = base.identifiers.get('exchange')
        eid = base.entity_id if base else {'stock': 'SEC:HK:' if exchange == 'HKEX' else 'SEC:CN:A:', 'fund': 'FUND:',
                                         'index': f'INDEX:{provider}:'}[kind] + code
        identifiers = {**(dict(base.identifiers) if base else {}), key: code}
        if exchange:
            identifiers['exchange'] = exchange
        if kind == 'index':
            identifiers['provider'] = provider or identifiers.get('provider') or identifiers.get('exchange')
        attrs = fund_attributes(item.get('fund_type'), item.get('fund_structure', 'unknown'),
                                item.get('exposure_scope', 'unknown')) if kind == 'fund' else {'asset_type': kind}
        if base:
            for key, value in base.attributes.items():
                if attrs.get(key) in (None, 'unknown'):
                    attrs[key] = value
        attrs.update(item.get('attributes', {}))
        if kind=='index':
            attrs.setdefault('currency','unknown')
            attrs.setdefault('return_type','unknown')
        instrument = f'{exchange}:{code}' if kind != 'index' and exchange else None
        attrs.update(identity_status='verified', listing_status='unknown')
        if instrument:
            attrs.update(currency=attrs['currency'] if exchange == 'HKEX' else 'CNY',
                         quantity_unit='份' if kind == 'fund' else '股')
        if kind == 'stock':
            link_identity(exchange, code, name, attrs)
        binding = {'entity_id': eid, 'identifiers': identifiers, 'attributes': attrs, 'instrument_key': instrument}
        version = binding_version(binding)
        rows.append({**binding, 'identity_version': version, 'kind': kind, 'entity_type_code': type_code,
                     'code': code, 'name': name, 'exchange': exchange,
                     'market': {'SSE': '沪市', 'SZSE': '深市', 'BSE':'北交所', 'HKEX':'香港'}.get(exchange, provider or '市场待核实'),
                     'type': {'stock': '股票', 'fund': 'ETF' if attrs.get('fund_structure') == 'etf' else '基金', 'index': '指数'}[kind],
                     'aliases': list(dict.fromkeys([*(item.get('aliases') or []),
                         *(stock_aliases(code, name) if kind == 'stock' else []),
                         *([base.canonical_name, *base.aliases] if base else [])]))})
    return rows


def fund_records(items):
    return normalize([{'code': str(r.get('基金代码', '')).zfill(6), 'name': r.get('基金简称', ''),
                       'kind': 'fund', 'fund_type': r.get('基金类型')} for r in items])


def index_records():
    return normalize([{'code': e.identifiers['index_code'], 'name': e.canonical_name,
                       'kind': 'index', 'provider': e.identifiers.get('provider') or e.identifiers.get('exchange'),
                       'aliases': list(e.aliases)} for e in Gazetteer().entities
                      if e.entity_type_code == 'ENTITY_01_03' and 'index_code' in e.identifiers])
