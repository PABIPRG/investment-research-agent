"""Brief technical data uses its own closing date and preserves useful partials."""
from collections import deque
from datetime import date, timedelta
import multiprocessing
import time
import unittest
from unittest.mock import patch

from huohuo.market.technical import fetch_technical

REFERENCE = date(2026, 10, 27)
REQUEST = {'code': '000001', 'lookback': 60}


def bars(count=60, *, end=REFERENCE, volume=1000, amount=10000):
    return [{'date': (end - timedelta(days=count - i - 1)).isoformat(),
             'open': 10 + i / 10, 'close': 10.05 + i / 10,
             'high': 10.2 + i / 10, 'low': 9.8 + i / 10,
             'volume': volume, 'amount': amount} for i in range(count)]


def _primary_technical(code, lookback):
    return bars(20)


def _slow_technical(code, lookback):
    time.sleep(10)
    return []


def _technical_source(request):
    if request['source'] == 'eastmoney':
        return _primary_technical(request['code'], request['lookback'])
    if request['source'] == 'baostock':
        return _slow_technical(request['code'], request['lookback'])
    return []


def _technical_section(request):
    from huohuo.market import technical
    with patch.object(technical, '_read_technical_source', _technical_source, create=True), \
         patch.object(technical, 'eastmoney', _primary_technical), \
         patch.object(technical, 'baostock', _slow_technical), \
         patch.object(technical, 'sina', return_value=[]):
        return technical.fetch_technical(REQUEST, reference_date=REFERENCE, deadline=request['deadline'])


class BriefTechnicalTests(unittest.TestCase):
    def query(self, east=None, third=None, sina=None, **kwargs):
        with patch('huohuo.market.technical.eastmoney', return_value=east or []), \
             patch('huohuo.market.technical.baostock', return_value=third or []), \
             patch('huohuo.market.technical.sina', return_value=sina or []):
            return fetch_technical(REQUEST, reference_date=REFERENCE, **kwargs)

    def test_trims_after_reference_before_computing_and_keeps_complete_window(self):
        reference = bars()
        later = dict(reference[-1], date=(REFERENCE + timedelta(days=1)).isoformat(),
                     open=1000, high=1001, low=999, close=1000)
        expected = self.query(east=reference)
        actual = self.query(east=reference + [later])
        self.assertEqual(actual['data']['indicators'], expected['data']['indicators'])
        self.assertEqual(actual['data']['through'], REFERENCE.isoformat())
        self.assertEqual(actual['data']['reference_date'], REFERENCE.isoformat())
        self.assertEqual(actual['as_of'], expected['as_of'])
        self.assertEqual(len(actual['data']['bars']), 60)
        self.assertTrue(actual['complete'])
        self.assertFalse(any('无效' in warning for warning in actual['warnings']))

    def test_short_window_missing_volume_and_amount_preserves_price_indicators(self):
        result = self.query(east=bars(20, volume=None, amount=None))
        indicators, gaps = result['data']['indicators'], result['data']['indicator_gaps']
        self.assertIsNotNone(indicators['ma']['ma20'])
        self.assertIsNotNone(indicators['rsi']['rsi14'])
        self.assertIsNotNone(indicators['kdj']['k'])
        self.assertIsNotNone(indicators['boll']['mid'])
        self.assertIsNone(indicators['ma']['ma60'])
        self.assertIsNone(indicators['macd']['hist'])
        self.assertIsNone(indicators['pattern']['vol_ratio'])
        self.assertEqual(gaps['ma60'], {'reason': 'history_insufficient', 'required_bars': 60, 'available_bars': 20})
        self.assertEqual(gaps['macd']['required_bars'], 36)
        self.assertNotIn('ma20', gaps)
        self.assertNotIn('rsi14', gaps)
        self.assertFalse(result['complete'])

    def test_missing_amount_does_not_force_another_source(self):
        with patch('huohuo.market.technical.eastmoney', return_value=bars(amount=None)), \
             patch('huohuo.market.technical.baostock') as third, \
             patch('huohuo.market.technical.sina') as fallback:
            result = fetch_technical(REQUEST, reference_date=REFERENCE)
        self.assertEqual(result['source'], 'eastmoney')
        self.assertEqual(result['data']['indicator_gaps'], {})
        self.assertFalse(result['complete'])
        third.assert_not_called()
        fallback.assert_not_called()

    def test_qfq_fallback_replaces_old_malformed_or_short_primary(self):
        for primary in (bars(end=REFERENCE - timedelta(days=1)), bars(5),
                        [dict(bars()[-1], close=None)]):
            with self.subTest(primary=primary[-1]):
                result = self.query(east=primary, third=bars(), sina=bars())
                self.assertEqual(result['source'], 'baostock')
                self.assertEqual(result['data']['adjustment'], 'qfq')
                self.assertEqual(len(result['data']['bars']), 60)
                self.assertEqual(result['data']['indicator_gaps'], {})

    def test_brief_prefers_qfq_while_direct_query_preserves_sina_behavior(self):
        with patch('huohuo.market.technical.eastmoney', return_value=[]), \
             patch('huohuo.market.technical.sina', return_value=bars(amount=None)), \
             patch('huohuo.market.technical.baostock', return_value=bars()) as third:
            direct = fetch_technical(REQUEST)
            third.assert_not_called()
            brief = fetch_technical(REQUEST, reference_date=REFERENCE)
        self.assertEqual(direct['source'], 'sina')
        self.assertEqual(brief['source'], 'baostock')

    def test_unadjusted_fallback_remains_explicit_and_partial(self):
        result = self.query(sina=bars(amount=None))
        self.assertEqual(result['source'], 'sina')
        self.assertEqual(result['data']['adjustment'], 'unadjusted')
        self.assertIsNotNone(result['data']['indicators']['rsi']['rsi14'])
        self.assertFalse(result['complete'])
        self.assertTrue(any('未复权' in warning for warning in result['warnings']))

    def test_older_daily_series_does_not_form_current_date_indicators(self):
        result = self.query(east=bars(end=REFERENCE - timedelta(days=1)))
        self.assertEqual(result['data']['through'], (REFERENCE - timedelta(days=1)).isoformat())
        self.assertEqual(result['data']['indicator_gaps']['rsi14']['reason'], 'reference_date_missing')
        self.assertIsNone(result['data']['indicators']['rsi']['rsi14'])
        self.assertFalse(result['complete'])

    def test_malformed_bar_does_not_stitch_separate_windows(self):
        primary = bars(61)
        primary[-11]['close'] = None
        result = self.query(east=primary)
        self.assertEqual(len(result['data']['bars']), 10)
        self.assertIsNone(result['data']['indicators']['ma']['ma20'])
        self.assertEqual(result['data']['indicator_gaps']['ma20']['available_bars'], 10)
        self.assertTrue(any('无效' in warning for warning in result['warnings']))

    def test_deadline_prevents_starting_sources(self):
        with patch('huohuo.market.technical.monotonic', return_value=10), \
             patch('huohuo.market.technical.eastmoney') as primary, \
             patch('huohuo.market.technical.baostock') as third, \
             patch('huohuo.market.technical.sina') as fallback:
            result = fetch_technical(REQUEST, reference_date=REFERENCE, deadline=10)
        self.assertEqual(result['status'], 'unavailable')
        primary.assert_not_called()
        third.assert_not_called()
        fallback.assert_not_called()

    def test_best_partial_survives_a_hung_fallback_under_outer_deadline(self):
        from huohuo.market.source_jobs import run_sources
        before = {process.pid for process in multiprocessing.active_children()}
        start = time.monotonic()
        deadline = start + 4
        result = dict(run_sources(deque([('technical', {'deadline': deadline})]),
                                  _technical_section, deadline=deadline))['technical']
        self.assertEqual(result.get('status'), 'ok', result)
        self.assertEqual(result['source'], 'eastmoney')
        self.assertEqual(len(result['data']['bars']), 20)
        self.assertIsNotNone(result['data']['indicators']['ma']['ma20'])
        self.assertIsNotNone(result['data']['indicators']['rsi']['rsi14'])
        self.assertIn('ma60', result['data']['indicator_gaps'])
        self.assertFalse(result['complete'])
        self.assertLess(time.monotonic() - start, 5.5)
        self.assertEqual({process.pid for process in multiprocessing.active_children()}, before)

    def test_missing_recent_volume_only_masks_pattern_and_no_false_close_position(self):
        source = bars()
        source[-1]['volume'] = None
        result = self.query(east=source)
        self.assertEqual(result['data']['indicator_gaps']['pattern']['reason'], 'volume_missing')
        self.assertIsNotNone(result['data']['indicators']['ma']['ma60'])
        self.assertIsNone(result['data']['indicators']['pattern']['vol_ratio'])
        self.assertIsNone(result['data']['indicators']['support_resistance']['pos'])

    def test_zero_five_day_volume_keeps_price_metrics_and_marks_pattern_unknown(self):
        result = self.query(east=bars(volume=0))
        self.assertEqual(result['data']['indicator_gaps']['pattern']['reason'], 'volume_missing')
        self.assertIsNone(result['data']['indicators']['pattern']['vol_ratio'])
        self.assertIsNotNone(result['data']['indicators']['ma']['ma60'])

    def test_future_reference_is_rejected_before_any_source(self):
        with patch('huohuo.market.technical.eastmoney') as primary:
            with self.assertRaises(ValueError):
                fetch_technical(REQUEST, reference_date=date(2999, 1, 1))
        primary.assert_not_called()


if __name__ == '__main__':
    unittest.main()
