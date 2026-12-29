"""Baostock 第三日线回退：只读匿名公共 TCP；不接受凭据或端点。"""
import contextlib
import io
import json
import os
import socket
import subprocess
import sys
import threading
from datetime import datetime, timedelta

from .contracts import CN, bounded_int, number, security_code
from .history_window import MAX_DAILY_ROWS, earliest_start
from .process import utf8_process_env

DEADLINE = 6
BATCH_DEADLINE = 12
# 换手率 turn、前收 preclose 让盘前简报不必再回退到无量的 K 线。
FIELDS = ('date', 'open', 'high', 'low', 'close', 'preclose', 'volume', 'amount', 'turn', 'pctChg')
HOST, PORT = 'public-api.baostock.com', 10030
INDEX_SYMBOLS = {'000001': 'sh.000001', '399001': 'sz.399001',
                 '399006': 'sz.399006', '000300': 'sh.000300'}


def symbol(code, indices=False):
    """把 A 股代码或四个基准指数映射为 Baostock 符号；其余身份一律拒绝。"""
    if indices:
        if code not in INDEX_SYMBOLS:
            raise ValueError('unsupported Baostock index code')
        return INDEX_SYMBOLS[code]
    code = security_code(code)
    return ('sh.' if code.startswith('6') else 'sz.') + code


def _query(sdk, sym, lookback, start, end, adjustment="2"):
    result = sdk.query_history_k_data_plus(
        sym, ','.join(FIELDS), start_date=start.isoformat(), end_date=end.isoformat(),
        frequency='d', adjustflag=adjustment)
    if result.error_code != '0':
        raise ValueError('Baostock daily query unavailable')
    rows = []
    # 每个自然日最多一根，另读一次判断是否已正常结束分页。
    for _ in range((end - start).days + 2):
        if not result.next():
            break
        values = result.get_row_data()
        if len(values) != len(FIELDS):
            raise ValueError('Baostock daily shape mismatch')
        row = dict(zip(FIELDS, values))
        day = datetime.strptime(row['date'], '%Y-%m-%d').date()
        if not start <= day <= end:
            raise ValueError('Baostock daily date outside requested window')
        rows.append({'date': day.isoformat(), **{key: number(row[key]) for key in FIELDS[1:]}})
    else:
        raise ValueError('Baostock daily row limit exceeded')
    if result.error_code != '0':
        raise ValueError('Baostock daily pagination failed')
    return rows[-lookback:]


def read_sdk(sdk, code, lookback, *, indices=False, adjustment="2", start_date=None, end_date=None):
    """由隔离子进程调用；公开 SDK 日线价格元/股、成交量股、成交额元、换手率%。"""
    if adjustment not in {'2', '3'}: raise ValueError('unsupported adjustment')
    sym = symbol(code, indices)
    explicit = bool(start_date and end_date)
    lookback = bounded_int(lookback, 20, MAX_DAILY_ROWS if explicit else 250, 'lookback')
    end = datetime.strptime(end_date,"%Y-%m-%d").date() if end_date else datetime.now(CN).date()
    start = datetime.strptime(start_date,"%Y-%m-%d").date() if start_date else end - timedelta(days=lookback * 2 + 20)
    if start > end or start < earliest_start(end) or (not explicit and (end-start).days > 520):
        raise ValueError("unsupported Baostock history window")
    logged_in = False
    try:
        login = sdk.login(user_id='anonymous', password='123456')
        if login.error_code != '0':
            raise ValueError('Baostock public anonymous login unavailable')
        logged_in = True
        return _query(sdk, sym, lookback, start, end, adjustment)
    finally:
        if logged_in:
            sdk.logout()


def read_many(sdk, codes, lookback, *, indices=False, adjustment="2"):
    """一次登录取多只证券；单只失败只留空列表，由调用方逐只回退，不整体作废。"""
    codes = list(codes)
    if not 1 <= len(codes) <= 20:
        raise ValueError('unsupported Baostock batch size')
    lookback = bounded_int(lookback, 20, 250, 'lookback')
    if adjustment not in {'2', '3'}: raise ValueError('unsupported adjustment')
    symbols = [(code, symbol(code, indices)) for code in codes]
    end = datetime.now(CN).date()
    start = end - timedelta(days=lookback * 2 + 20)
    logged_in = False
    try:
        login = sdk.login(user_id='anonymous', password='123456')
        if login.error_code != '0':
            raise ValueError('Baostock public anonymous login unavailable')
        logged_in = True
        out = {}
        for code, sym in symbols:
            try:
                out[code] = _query(sdk, sym, lookback, start, end, adjustment)
            except Exception:
                # 单只证券异常不拖垮整批；调用方按缺行回退 K 线。
                out[code] = []
        return out
    finally:
        if logged_in:
            sdk.logout()


def fetch_daily(code, lookback, *, indices=False, adjustment="2"):
    symbol(code, indices)
    if adjustment not in {'2', '3'}: raise ValueError('unsupported adjustment')
    request = {'code': code, 'lookback': bounded_int(lookback, 20, 250, 'lookback')}
    if indices or adjustment != '2': request.update(indices=indices, adjustment=adjustment)
    result = subprocess.run([sys.executable, '-m', 'huohuo.market.baostock_daily'],
                            input=json.dumps(request), capture_output=True, text=True,
                            encoding='utf-8', errors='strict', timeout=DEADLINE + 1,
                            env=utf8_process_env())
    if result.returncode or len(result.stdout) > 200_000:
        raise ValueError('Baostock isolated daily query unavailable')
    rows = json.loads(result.stdout)
    if not isinstance(rows, list) or len(rows) > lookback:
        raise ValueError('Baostock daily response exceeds bound')
    return rows


def fetch_many(codes, lookback, *, indices=False, adjustment="2"):
    codes = list(codes)
    if not 1 <= len(codes) <= 20:
        raise ValueError('unsupported Baostock batch size')
    for code in codes:
        symbol(code, indices)  # 先校验身份，绝不把任意符号发给来源。
    if adjustment not in {'2', '3'}: raise ValueError('unsupported adjustment')
    request = {'codes': codes, 'lookback': bounded_int(lookback, 20, 250, 'lookback'),
               'indices': bool(indices)}
    if adjustment != '2': request['adjustment'] = adjustment
    result = subprocess.run([sys.executable, '-m', 'huohuo.market.baostock_daily'],
                            input=json.dumps(request), capture_output=True, text=True,
                            encoding='utf-8', errors='strict', timeout=BATCH_DEADLINE + 1,
                            env=utf8_process_env())
    if result.returncode or len(result.stdout) > 1_000_000:
        raise ValueError('Baostock isolated batch query unavailable')
    rows = json.loads(result.stdout)
    if not isinstance(rows, dict) or set(rows) - set(codes):
        raise ValueError('Baostock batch response exceeds bound')
    return rows


def worker():
    request = json.loads(sys.stdin.read(5000))
    if not isinstance(request, dict) or set(request) - {'code', 'codes', 'lookback', 'indices', 'adjustment'}:
        raise ValueError('invalid Baostock request')
    batch = 'codes' in request
    indices = request.get('indices', False)
    adjustment = request.get('adjustment', '2')
    if not isinstance(indices, bool) or adjustment not in {'2', '3'}:
        raise ValueError('invalid Baostock options')
    lookback = bounded_int(request.get('lookback'), 20, 250, 'lookback')
    if batch:
        codes = request.get('codes')
        if not isinstance(codes, list) or not 1 <= len(codes) <= 20 or 'code' in request:
            raise ValueError('invalid Baostock batch request')
        for code in codes: symbol(code, indices)
    else:
        if 'code' not in request: raise ValueError('missing Baostock code')
        code = request['code']
        symbol(code, indices)
    watchdog = threading.Timer(BATCH_DEADLINE if batch else DEADLINE, lambda: os._exit(124))
    watchdog.daemon = True
    watchdog.start()
    try:
        import baostock as sdk
        import baostock.common.context as context
        import baostock.common.contants as constants
        if (constants.BAOSTOCK_SERVER_IP, constants.BAOSTOCK_SERVER_PORT) != (HOST, PORT):
            raise ValueError('unexpected Baostock endpoint')
        context.apiKey = '0'
        socket.setdefaulttimeout(2)
        with contextlib.redirect_stdout(io.StringIO()):
            if batch:
                rows = read_many(sdk, codes, lookback, indices=indices, adjustment=adjustment)
            else:
                rows = read_sdk(sdk, code, lookback, **({"indices": indices, "adjustment": adjustment} if indices or adjustment != "2" else {}))
        print(json.dumps(rows, allow_nan=False))
    finally:
        watchdog.cancel()


if __name__ == '__main__':
    worker()
