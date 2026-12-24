"""Current exchange listings and supported aliases. Never derives trading permissions."""
import re
from datetime import date, datetime, timedelta
from threading import Lock
from zoneinfo import ZoneInfo

from .exchange_directory import ExchangeDirectoryError, HKEX_URL

# Cross-references checked against the exchange lists cited in the V1.5 design.
# These entries cannot create a security. Each lookup needs a current matching
# listing; a different name, code or share class disables the link.
BSE_CODES = {
    '920185': ('835185', '贝特瑞'),
    '920799': ('830799', '艾融软件'),
    '920982': ('832982', '锦波生物'),
}
BSE_SOURCE = 'https://www.bse.cn/service/code_mapping.html'
SOURCES = {
    'BSE': ('北交所上市公司名录', 'https://www.bse.cn/nq/listedcompany.html'),
    'HKEX': ('港交所证券名单', HKEX_URL),
}
# Stock short names indexed by the official English counter name (including
# the RMB suffix). Ambiguous names deliberately remain multiple candidates.
HK_NAMES = {
    'BYD COMPANY': ('比亚迪股份', '比亞迪股份', '比亚迪', '比亞迪'),
    'BYD ELECTRONIC': ('比亚迪电子', '比亞迪電子'),
    'CHINA SHENHUA': ('中国神华', '中國神華'),
    'TENCENT': ('腾讯控股', '騰訊控股'),
    'CKH HOLDINGS': ('长和', '長和'),
}
AH_LINKS = {
    '01211': ('BYD COMPANY', '002594', '比亚迪', 'SZSE'),
    '01088': ('CHINA SHENHUA', '601088', '中国神华', 'SSE'),
}
AH_ISINS = {'01211':'CNE100000296', '01088':'CNE1000002R0'}
_HK_TERMS = {name.casefold() for names in HK_NAMES.values() for name in names}
_HK_TERMS.update(name.casefold() for name in HK_NAMES)


def market_targets(keyword, explicit, hints, *, unmatched):
    if explicit:
        return [explicit] if explicit in SOURCES else []
    if keyword == '00000':
        return []
    if re.fullmatch(r'[0-9]{5}', keyword):
        return ['HKEX']
    if re.fullmatch(r'[0-9]{6}', keyword):
        return ['BSE'] if keyword.startswith(('92','43','83','87','88')) else []
    if hints or keyword in _HK_TERMS:
        return ['HKEX']
    if any(keyword in (name, old) for old, name in BSE_CODES.values()):
        return ['BSE']
    return list(SOURCES) if unmatched and len(keyword) >= 2 else []


def _listed_aliases(row):
    name = row['name'].strip().upper()
    base = name.removesuffix('-R')
    labels = HK_NAMES.get(base, ())
    if name.endswith('-R'):
        return [s + '-R' for s in labels]
    return list(labels)


def link_identity(exchange, code, name, attributes):
    """Use verified facts only. A counter key and a share-class identity differ."""
    if exchange == 'BSE':
        attributes.update(security_id='SEC:CN:A:' + code, issuer_id='CO:CN:A:' + code)
        pair = BSE_CODES.get(code)
        if pair and name == pair[1] and not attributes.get('mapping_conflict'):
            attributes.update(previous_code=pair[0], code_valid_from='2025-10-09', mapping_source=BSE_SOURCE)
        if code == '920002' and name == '万达轴承' and not attributes.get('mapping_conflict'):
            attributes.update(original_code=code, mapping_source=SOURCES['BSE'][1])
    elif exchange == 'HKEX':
        isin = attributes.get('isin')
        attributes.update(security_id='ISIN:' + isin if isin else 'HKEX:' + code,
                          issuer_id=attributes.get('paired_issuer') or 'CO:HK:' + (isin or code))
        pair = AH_LINKS.get(code)
        if pair and name.upper() == pair[0] and isin == AH_ISINS[code]:
            attributes.update(issuer_id='CO:CN:A:' + pair[1], a_share=pair[3] + ':' + pair[1],
                              mapping_source='HKEX Market Data Collaboration Stock List ' + pair[3])
    elif exchange in ('SSE','SZSE'):
        for hk_code, (_, a_code, a_name, market) in AH_LINKS.items():
            if (code, name, exchange) == (a_code, a_name, market):
                attributes.update(issuer_id='CO:CN:A:' + code, security_id='SEC:CN:A:' + code,
                                  mapping_source='HKEX Market Data Collaboration Stock List ' + market)


def _prepare(exchange, rows, previous):
    if not isinstance(rows, list) or not rows:
        raise ValueError('empty directory')
    if previous and len(rows) < len(previous) * .9:
        raise ValueError('unexpected directory shrink')
    index = {}
    for raw in rows:
        code, name = raw['code'], raw['name'].strip()
        expected = r'92[0-9]{4}' if exchange == 'BSE' else r'[0-9]{5}'
        if (raw.get('exchange') != exchange or raw.get('kind') != 'stock' or not name
                or not re.fullmatch(expected, code) or code in index):
            raise ValueError('invalid listing')
        attrs = dict(raw.get('attributes', {}))
        prior = previous.get(code, {}).get('attributes', {})
        if any(prior.get(k) and prior[k] != attrs.get(k)
               for k in ('isin','currency','board','previous_code','rmb_counter','listing_date')):
            raise ValueError('exchange listing identity changed')
        aliases = list(raw.get('aliases') or [])
        if exchange == 'BSE':
            if code in BSE_CODES and BSE_CODES[code][1] == name and not attrs.get('mapping_conflict'):
                aliases.append(BSE_CODES[code][0])
            if any(old in aliases and (new != code or expected_name != name)
                   for new, (old, expected_name) in BSE_CODES.items()):
                raise ValueError('conflicting old code')
        else:
            if attrs.get('currency') not in ('HKD', 'CNY'):
                raise ValueError('unverified counter')
            aliases.extend(_listed_aliases(raw))
        index[code] = {**raw, 'name': name, 'aliases': list(dict.fromkeys(aliases)), 'attributes': attrs}
    if exchange == 'HKEX':
        # Only pair the actual published HKD and RMB counters of the same
        # security. Never construct a second code by replacing the first digit.
        by_isin = {}
        for row in index.values():
            if isin := row['attributes'].get('isin'):
                by_isin.setdefault(isin, []).append(row)
        for isin, pair in by_isin.items():
            if len(pair) != 2 or {r['attributes']['currency'] for r in pair} != {'CNY', 'HKD'}:
                continue
            if len({r['attributes'].get('share_class') for r in pair}) != 1:
                continue
            primary = next(r for r in pair if r['attributes']['currency'] == 'HKD')
            secondary = next(r for r in pair if r['attributes']['currency'] == 'CNY')
            if primary['attributes'].get('rmb_counter') != secondary['code']:
                continue
            # The unsuffixed English security name may refer to either
            # verified counter. A code or an explicit -R stays unambiguous.
            if secondary['name'] == primary['name'] + '-R':
                secondary['aliases'] = list(dict.fromkeys([*secondary['aliases'],primary['name']]))
            for row in pair:
                row['attributes']['counter_codes'] = sorted(r['code'] for r in pair)
                link = AH_LINKS.get(primary['code'])
                if link and primary['name'].upper() == link[0] and isin == AH_ISINS[primary['code']]:
                    row['attributes']['paired_issuer'] = 'CO:CN:A:' + link[1]
    return index


def _check_edition(market, index, previous, now):
    from ..data_plane.listed_sessions import expected, ZONES
    editions = {r.get('directory_as_of') for r in index.values()}
    prior = next(iter(previous.values()),{}).get('directory_as_of')
    if not prior and editions == {None}:
        # Injected local readers can supply only a fetch time.
        return
    if len(editions) != 1 or None in editions:
        raise ExchangeDirectoryError('名录版本日期不一致')
    published = date.fromisoformat(editions.pop())
    today = datetime.fromtimestamp(now,ZoneInfo(ZONES[market])).date()
    if prior and published < date.fromisoformat(prior):
        raise ExchangeDirectoryError('名录版本早于上次核实时间')
    if not today - timedelta(days=14) <= published <= today:
        raise ExchangeDirectoryError('名录日期异常或已过期')
    sessions = expected(market,published+timedelta(days=1),today-timedelta(days=1))
    if sessions is not None and len(sessions)>1:
        raise ExchangeDirectoryError('名录更新滞后')
    if previous and any(r.get('supplement_unavailable') for r in index.values()) and not any(
            r.get('supplement_unavailable') for r in previous.values()):
        raise ExchangeDirectoryError('补充名录未完整核实')


class ExchangeIndex:
    """One atomic refresh per market. Failed or incomplete lists cannot replace the last good one."""
    def __init__(self, exchange):
        self.exchange = exchange
        self.lock = Lock()
        self.clear()

    def clear(self):
        with self.lock:
            self.index, self.loaded, self.retry, self.reason = {}, None, 0, None

    def lookup(self, keyword, hints, loader, now, ttl, retry):
        with self.lock:
            if (self.loaded is None or now >= self.loaded + ttl) and now >= self.retry:
                try:
                    index = _prepare(self.exchange, loader(self.exchange), self.index)
                    _check_edition(self.exchange,index,self.index,now)
                except Exception as error:
                    self.retry = now + retry
                    self.reason = (str(error) if isinstance(error, ExchangeDirectoryError) else
                                   '名录请求超时' if isinstance(error, TimeoutError) else
                                   '名录完整性或身份校验失败' if isinstance(error, ValueError) else '名录暂时无法读取')
                else:
                    self.index, self.loaded, self.retry, self.reason = index, now, 0, None
            index, loaded, reason = self.index, self.loaded, self.reason
        provider, url = SOURCES[self.exchange]
        source = {'provider': provider, 'url': url, 'market': self.exchange, 'fetched_at': loaded,
                  'status': 'ok' if loaded is not None and now < loaded + ttl else 'stale' if index else 'unavailable'}
        if stamp := next(iter(index.values()),{}).get("directory_as_of"):
            source["as_of"] = stamp
        if reason:
            source['reason'] = reason
        if (self.exchange=='BSE' and re.fullmatch(r'[48][0-9]{5}', keyword)
                and any(r.get('supplement_unavailable') for r in index.values()) and not reason):
            source.update(status='partial', reason='换码资料未完整核实，请补充当前北交所代码')
        matches = []
        for code, row in index.items():
            aliases = row['aliases']
            if self.exchange == 'HKEX' and code in hints:
                aliases = list(dict.fromkeys([*aliases, hints[code]]))
            if keyword == code or any(keyword in n.casefold() for n in [row['name'], *aliases]):
                matches.append({**row, 'aliases': aliases})
        # An English-only index cannot prove that a Chinese name does not exist.
        if self.exchange == 'HKEX' and not matches and re.search(r'[\u4e00-\u9fff]', keyword) and not reason:
            source.update(status='partial', reason='中文名称覆盖不完整，请补充香港柜台代码')
        return matches, source
