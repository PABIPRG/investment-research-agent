"""Baostock 公共第三回退：固定查询、进程截止、单位/未知与行数上限。"""
import json
import subprocess
import sys
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock, patch

from huohuo.market.baostock_daily import (BATCH_DEADLINE, DEADLINE, FIELDS, INDEX_SYMBOLS, fetch_daily,
                                          fetch_many, read_many, read_sdk)
from huohuo.market.contracts import CN


class Result:
    error_code = '0'

    def __init__(self, rows):
        self.rows = iter(rows)
        self.current = None

    def next(self):
        self.current = next(self.rows, None)
        return self.current is not None

    def get_row_data(self):
        return self.current


def sdk(rows):
    return SimpleNamespace(login=Mock(return_value=SimpleNamespace(error_code='0')),
                           logout=Mock(), query_history_k_data_plus=Mock(return_value=Result(rows)))


def batch_sdk(rows):
    """每次查询返回新的迭代器；批量读取同一会话会连续调用多次。"""
    return SimpleNamespace(login=Mock(return_value=SimpleNamespace(error_code='0')), logout=Mock(),
                           query_history_k_data_plus=Mock(side_effect=lambda *args, **kwargs: Result(rows)))


def row(**changes):
    values = {"date": datetime.now(CN).date().isoformat(), "open": "10", "high": "11", "low": "9",
              "close": "10", "preclose": "9.5", "volume": "1000", "amount": "10000",
              "turn": "1.5", "pctChg": "5.0"}
    return [changes.get(key, values[key]) for key in FIELDS]


class BaostockTests(unittest.TestCase):
    def test_explicit_strategy_window_keeps_every_day_and_limits_recent_reads(self):
        start = datetime(2019, 12, 28)
        dates = [(start + timedelta(days=i)).date().isoformat() for i in range(2558)]
        client = sdk([row(date=d) for d in dates])
        result = read_sdk(client, '600519', len(dates), start_date=dates[0], end_date=dates[-1])
        self.assertEqual([r['date'] for r in result], dates)
        client = sdk([])
        for args in ({}, dict(start_date="2019-12-27", end_date=dates[-1])):
            with self.assertRaises(ValueError):
                read_sdk(client, '600519', len(dates), **args)
        client.login.assert_not_called()

    def test_anonymous_readonly_qfq_query_and_units(self):
        client = sdk([row()])
        result = read_sdk(client, '600519', 20)
        client.login.assert_called_once_with(user_id='anonymous', password='123456')
        args, kwargs = client.query_history_k_data_plus.call_args
        self.assertEqual(args, ('sh.600519', 'date,open,high,low,close,preclose,volume,amount,turn,pctChg'))
        self.assertEqual(kwargs['frequency'], 'd')
        self.assertEqual(kwargs['adjustflag'], '2')
        self.assertEqual(result[0]['volume'], 1000)
        self.assertEqual(result[0]['amount'], 10000)
        self.assertEqual(result[0]['preclose'], 9.5)
        self.assertEqual(result[0]['turn'], 1.5)
        self.assertEqual(result[0]['pctChg'], 5.0)
        client.logout.assert_called_once_with()

    def test_batch_uses_one_login_and_maps_each_code(self):
        client = batch_sdk([row()])
        result = read_many(client, ['600519', '000001'], 20)
        client.login.assert_called_once_with(user_id='anonymous', password='123456')
        self.assertEqual(client.query_history_k_data_plus.call_count, 2)
        self.assertEqual(set(result), {'600519', '000001'})
        self.assertIn('sh.600519', [call.args[0] for call in client.query_history_k_data_plus.call_args_list])
        self.assertIn('sz.000001', [call.args[0] for call in client.query_history_k_data_plus.call_args_list])
        self.assertEqual(result['600519'][0]['turn'], 1.5)
        client.logout.assert_called_once_with()

    def test_batch_index_symbols_and_partial_failure_fall_back_per_code(self):
        client = batch_sdk([row()])
        result = read_many(client, list(INDEX_SYMBOLS), 20, indices=True)
        self.assertEqual(result['000300'][0]['close'], 10)
        self.assertEqual(client.query_history_k_data_plus.call_args_list[0].args[0], 'sh.000001')
        with self.assertRaises(ValueError):
            read_many(client, ['000999'], 20, indices=True)

    def test_batch_query_failure_only_empties_that_code(self):
        class Failing(Result):
            error_code = '1'

        def query(sym, *args, **kwargs):
            return Failing([]) if sym == 'sz.000001' else Result([row()])
        client = SimpleNamespace(login=Mock(return_value=SimpleNamespace(error_code='0')), logout=Mock(),
                                 query_history_k_data_plus=Mock(side_effect=query))
        result = read_many(client, ['600519', '000001'], 20)
        self.assertEqual(result['000001'], [])
        self.assertEqual(len(result['600519']), 1)
        client.logout.assert_called_once_with()

    def test_nonfinite_unknown_and_invalid_dates(self):
        client = sdk([row(volume='NaN', amount='inf')])
        result = read_sdk(client, '000001', 20)
        self.assertIsNone(result[0]['volume'])
        self.assertIsNone(result[0]['amount'])
        for date in ('1999-01-01', (datetime.now(CN).date() + timedelta(days=1)).isoformat()):
            client = sdk([row(date=date)])
            with self.assertRaises(ValueError):
                read_sdk(client, '000001', 20)
            client.logout.assert_called_once_with()

    def test_row_limit_login_failure_and_pagination_failure(self):
        client = sdk([row()] * 523)
        with self.assertRaises(ValueError):
            read_sdk(client, '600519', 250)
        client.logout.assert_called_once_with()
        client = sdk([])
        client.login.return_value.error_code = '1'
        with self.assertRaises(ValueError):
            read_sdk(client, '600519', 20)
        client.logout.assert_not_called()
        client = sdk([])
        client.query_history_k_data_plus.return_value.error_code = '1'
        with self.assertRaises(ValueError):
            read_sdk(client, '600519', 20)
        client.logout.assert_called_once_with()

    def test_subprocess_timeout_is_bounded_not_empty_success(self):
        with patch('huohuo.market.baostock_daily.subprocess.run', side_effect=subprocess.TimeoutExpired('worker', DEADLINE + 1)) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                fetch_daily('600519', 20)
        self.assertEqual(run.call_args.kwargs['timeout'], 7)
        with patch('huohuo.market.baostock_daily.subprocess.run', return_value=SimpleNamespace(returncode=124, stdout='')):
            with self.assertRaises(ValueError):
                fetch_daily('600519', 20)

    def test_batch_subprocess_has_its_own_bound(self):
        with patch('huohuo.market.baostock_daily.subprocess.run',
                   side_effect=subprocess.TimeoutExpired('worker', BATCH_DEADLINE + 1)) as run:
            with self.assertRaises(subprocess.TimeoutExpired):
                fetch_many(['600519'], 20)
        self.assertEqual(run.call_args.kwargs['timeout'], BATCH_DEADLINE + 1)
        with self.assertRaises(ValueError):
            fetch_many(['920001'], 20)

    def test_isolated_worker_watchdog_exits_hanging_sdk(self):
        # 实际启动隔离进程；SDK 注入为卡住的纯本地替身，不访问任何网络。
        script = """
import io,sys,time,types
from huohuo.market import baostock_daily as b
b.DEADLINE=.1
b.read_sdk=lambda *args: time.sleep(10)
sys.stdin=io.StringIO('{"code":"600519","lookback":20}')
for name in ['baostock','baostock.common','baostock.common.context','baostock.common.contants']:
 sys.modules[name]=types.ModuleType(name)
sys.modules['baostock.common.contants'].BAOSTOCK_SERVER_IP=b.HOST
sys.modules['baostock.common.contants'].BAOSTOCK_SERVER_PORT=b.PORT
b.worker()
"""
        result = subprocess.run([sys.executable, '-c', script], capture_output=True, text=True, timeout=3)
        self.assertEqual(result.returncode, 124, result.stderr)


if __name__ == '__main__':
    unittest.main()
