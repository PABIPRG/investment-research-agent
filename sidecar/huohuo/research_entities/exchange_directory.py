"""Official stock directories. Return a complete batch or fail before replacing any cache."""
import json
import re
import time
from contextlib import closing
from datetime import datetime
from io import BytesIO
from zipfile import ZipFile

import requests

BSE_URL = 'https://www.bse.cn/nqxxController/nqxxCnzq.do'
HKEX_URL = 'https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx'
_MAX_BYTES = 8 * 1024 * 1024
_MAX_UNPACKED = 64 * 1024 * 1024
_NETWORK_BUDGET = 25
# Broad guards against partial exports, independent of a particular day's totals.
_MIN_BSE_STOCKS = 200
_MIN_HKEX_STOCKS = 2000
_MIN_HKEX_CODES = 5000
_HKEX_BOARDS = {'Equity Securities (Main Board)': 'Main Board', 'Equity Securities (GEM)': 'GEM'}


class ExchangeDirectoryError(ValueError):
    """Safe for the caller to keep as a refresh failure reason."""


def _download(session, exchange, deadline, data=None, *, supplement=None):
    method, url = ('POST', BSE_URL) if exchange == 'BSE' else ('GET', HKEX_URL)
    if supplement:
        method, url = 'GET', supplement
    for attempt in range(2):
        left = deadline - time.monotonic()
        if left <= 0:
            raise requests.Timeout()
        from ..data_plane.transport import before_http
        before_http(url)
        with session.request(method, url, data=data, stream=True, allow_redirects=False,
                             timeout=(min(4, left), min(8, left))) as response:
            # BSE can establish a session with a 307 back to this exact POST endpoint.
            if (exchange == 'BSE' and not attempt and response.status_code == (302 if supplement else 307)
                    and response.headers.get('Location') == url):
                continue
            if response.status_code != 200:
                raise ExchangeDirectoryError(f'{exchange} 名录请求失败（HTTP {response.status_code}）')
            body = bytearray()
            for chunk in response.iter_content(65536):
                if time.monotonic() >= deadline:
                    raise requests.Timeout()
                if len(body) + len(chunk) > _MAX_BYTES:
                    raise ExchangeDirectoryError(f'{exchange} 名录响应过大')
                body.extend(chunk)
            return body


def _text(value):
    return '' if value is None else value.strip()


def _isin(attributes, value):
    value = _text(value)
    if value:
        if not re.fullmatch(r'[A-Z]{2}[A-Z0-9]{9}[0-9]', value):
            raise ValueError()
        attributes['isin'] = value


def _bse_date(value):
    value = _text(value)
    if not value:
        return None
    if not re.fullmatch(r'[0-9]{8}', value):
        raise ExchangeDirectoryError('BSE 名录日期格式异常')
    return datetime.strptime(value, '%Y%m%d').date().isoformat()


def _bse_page(body, number):
    raw = body.decode('utf-8-sig').strip().removesuffix(';')
    if raw.startswith('null(') and raw.endswith(')'):
        raw = raw[5:-1]
    pages = json.loads(raw)
    if not isinstance(pages, list) or len(pages) != 1 or not isinstance(pages[0], dict):
        raise ExchangeDirectoryError('BSE 名录分页格式异常')
    page = pages[0]
    if any(type(page.get(k)) is not int for k in
           ('totalElements', 'totalPages', 'number', 'numberOfElements', 'size')):
        raise ExchangeDirectoryError('BSE 名录缺少有效分页信息')
    total, count, size = page['totalElements'], page['totalPages'], page['size']
    rows = page.get('content')
    if (not 1 <= count <= 100 or size < 1 or not _MIN_BSE_STOCKS <= total <= 1000
            or count != (total + size - 1) // size or number >= count
            or page['number'] != number or page.get('firstPage') is not (number == 0)
            or page.get('lastPage') is not (number == count - 1)
            or not isinstance(rows, list) or len(rows) != page['numberOfElements']
            or len(rows) != min(size, total - number * size)):
        raise ExchangeDirectoryError('BSE 名录页码、条数或总量异常')
    return (total, count, size), rows


def _bse(session, deadline):
    params = {'typejb': 'T', 'xxfcbj[]': '2', 'xxzqdm': '', 'sortfield': 'xxzqdm', 'sorttype': 'asc'}
    stocks, dates = [], set()
    number, metadata = 0, None
    while True:
        body = _download(session, 'BSE', deadline, {**params, 'page': str(number)})
        current, rows = _bse_page(body, number)
        if metadata and metadata != current:
            raise ExchangeDirectoryError('BSE 名录分页期间总量发生变化')
        metadata = current
        for row in rows:
            code, name = row.get('xxzqdm'), _text(row.get('xxzqjc'))
            if (not isinstance(code, str) or not re.fullmatch(r'920[0-9]{3}', code)
                    or not name or row.get('xxzqjb') != 'T' or row.get('xxfcbj') != '2'
                    or row.get('xxhbzl') != '00' or (stocks and code <= stocks[-1]['code'])):
                raise ExchangeDirectoryError('BSE 名录股票代码、名称、类别或排序异常')
            effective = _bse_date(row.get('xxjsrq'))
            if not effective:
                raise ExchangeDirectoryError('BSE 名录缺少日期')
            dates.add(effective)
            attrs = {'currency': 'CNY', 'share_class': 'A'}
            _isin(attrs, row.get('xxisin'))
            if listed := _bse_date(row.get('fxssrq')):
                attrs['listing_date'] = listed
            # xxzxsbsl is the minimum order quantity, not a board lot.
            alias = _text(row.get('xxywjc'))
            stocks.append({'code': code, 'name': name, 'kind': 'stock', 'exchange': 'BSE',
                           'directory_as_of': effective,
                           'aliases': [alias] if alias and alias != name else [], 'attributes': attrs})
        number += 1
        if number == metadata[1]:
            break
    codes = {r['code'] for r in stocks}
    if len(codes) != metadata[0] or len(dates) != 1 or not {'920002', '920185', '920982'} <= codes:
        raise ExchangeDirectoryError('BSE 名录总量、日期或样本核验失败')
    return stocks


def _hk_code(value):
    if type(value) is int:
        value = f'{value:05d}'
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{5}', value) or value == '00000':
        raise ExchangeDirectoryError('HKEX 名录证券代码异常')
    return value


def _ordinary_counter(code, name):
    # HKEX Stock Code Allocation Plan and stock short-name conventions. The Equity
    # bucket also contains temporary counters (including rights), preference shares,
    # SPACs and stapled securities. A -P or -W suffix alone is still ordinary equity.
    suffix = code[1:]
    return not ('2900' <= suffix <= '2999' or '8551' <= suffix <= '8600'
                or '4600' <= suffix <= '4699' or '7800' <= suffix <= '7999'
                or re.search(r'(?:-SS|-Z| RTS)(?:-PF)?$', name))


def _hk_stock(code, record):
    category, subtype = _text(record.get('Category')), _text(record.get('Sub-Category'))
    if not category or (category == 'Equity' and not subtype):
        raise ExchangeDirectoryError('HKEX 名录缺少证券类别')
    if category != 'Equity' or subtype not in _HKEX_BOARDS:
        return None
    name = _text(record.get('Name of Securities'))
    if not name:
        raise ExchangeDirectoryError('HKEX 名录缺少股票名称')
    if not _ordinary_counter(code, name):
        return None
    currency = {'RMB': 'CNY', 'CNY': 'CNY', 'HKD': 'HKD'}.get(_text(record.get('Trading Currency')))
    if not currency or currency != {'0': 'HKD', '8': 'CNY'}.get(code[0]):
        raise ExchangeDirectoryError('HKEX 名录柜台与币种不符')
    attrs = {'board': _HKEX_BOARDS[subtype], 'currency': currency}
    _isin(attrs, record.get('ISIN'))
    lot = record.get('Board Lot')
    if lot is not None and (value := str(lot).strip()):
        if not re.fullmatch(r'[1-9][0-9]*|[1-9][0-9]{0,2}(?:,[0-9]{3})+', value):
            raise ExchangeDirectoryError('HKEX 名录每手股数异常')
        attrs['lot_size'] = int(value.replace(',', ''))
    # Preserve the exchange's one-way hint. Never derive an inverse or merge by ISIN.
    partner = str(record.get('RMB Counter') or '').strip()
    if currency == 'HKD' and re.fullmatch(r'8[0-9]{4}', partner):
        attrs['rmb_counter'] = partner
    return {'code': code, 'name': name, 'kind': 'stock', 'exchange': 'HKEX',
            'aliases': [], 'attributes': attrs}


def _hk_as_of(sheet):
    stamp, = next(sheet.iter_rows(min_row=2,max_row=2,max_col=1,values_only=True))
    match = re.fullmatch(r"(?:Updatedasat|截至)(\d{1,2}/\d{1,2}/\d{4})", re.sub(r"\s+", "", _text(stamp)))
    if not match:
        raise ExchangeDirectoryError("HKEX 名录日期缺失")
    return datetime.strptime(match[1],"%d/%m/%Y").date().isoformat()


def _hkex(body):
    from openpyxl import load_workbook

    source = BytesIO(body)
    with ZipFile(source) as archive:
        if sum(m.file_size for m in archive.infolist()) > _MAX_UNPACKED:
            raise ExchangeDirectoryError('HKEX 名录解压后过大')
    with closing(load_workbook(source, read_only=True, data_only=True, keep_links=False)) as book:
        sheet = book['ListOfSecurities']
        # ListOfSecurities.xlsx may declare A1:R8 even when it contains thousands of rows.
        sheet.reset_dimensions()
        as_of = _hk_as_of(sheet)
        rows = sheet.iter_rows(min_row=3, max_col=32, values_only=True)
        columns = [_text(v) for v in next(rows)]
        required = ('Stock Code', 'Name of Securities', 'Category', 'Sub-Category', 'ISIN', 'Trading Currency')
        if any(columns.count(k) != 1 for k in required) or any(
                columns.count(k) > 1 for k in ('Board Lot', 'RMB Counter')):
            raise ExchangeDirectoryError('HKEX 名录表头异常')
        codes, stocks = set(), []
        for row_number, row in enumerate(rows, 4):
            # A sparse worksheet can otherwise expand a small XML file into millions of rows.
            if row_number > 100_100:
                raise ExchangeDirectoryError('HKEX 名录行数异常')
            if all(v is None for v in row):
                continue
            record = dict(zip(columns, row))
            code = _hk_code(record['Stock Code'])
            if code in codes:
                raise ExchangeDirectoryError('HKEX 名录证券代码重复')
            codes.add(code)
            if stock := _hk_stock(code, record):
                stock["directory_as_of"] = as_of
                stocks.append(stock)
    main_codes = {r['code'] for r in stocks if r['attributes']['board'] == 'Main Board'}
    # Individual securities can lack an ISIN. A mostly blank column is a broken export.
    if sum('isin' in r['attributes'] for r in stocks) < len(stocks) * 0.8:
        raise ExchangeDirectoryError('HKEX 名录 ISIN 大量缺失')
    # Sample both boards and the late RMB section of the workbook, not just its first rows.
    if (len(codes) < _MIN_HKEX_CODES or len(stocks) < _MIN_HKEX_STOCKS
            or not {'00285', '00700', '01211'} <= main_codes
            or not any(r['attributes']['board'] == 'GEM' for r in stocks)
            or not any(code.startswith('89') for code in main_codes)):
        raise ExchangeDirectoryError('HKEX 名录可能截断，证券总数、股票类别或柜台样本异常')
    return stocks


def load_exchange_catalog(exchange: str) -> list[dict]:
    """Read one exchange only. The caller owns freshness, mappings and cache replacement."""
    if exchange not in ('BSE', 'HKEX'):
        raise ValueError('仅支持 BSE 或 HKEX 名录')
    try:
        deadline = time.monotonic() + _NETWORK_BUDGET
        with requests.Session() as session:
            session.trust_env = False
            session.headers['User-Agent'] = 'Mozilla/5.0'
            if exchange == 'BSE':
                return _bse(session, deadline)
            return _hkex(_download(session, 'HKEX', deadline))
    except ExchangeDirectoryError:
        raise
    except requests.Timeout:
        raise ExchangeDirectoryError(f'{exchange} 名录请求超时') from None
    except requests.RequestException:
        raise ExchangeDirectoryError(f'{exchange} 名录网络请求失败') from None
    except Exception:
        # JSON, XML, ZIP and spreadsheet exceptions may include source data or URLs.
        raise ExchangeDirectoryError(f'{exchange} 名录文件或字段格式异常') from None
