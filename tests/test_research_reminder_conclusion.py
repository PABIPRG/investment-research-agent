"""Replay stored evidence and an intentionally reversed model comparison."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from huohuo.execution import Repository, digest
from huohuo.mandate_history import history_page
from huohuo.mandates import Mandates
from huohuo.market.brief_basis import validate_brief_basis
from huohuo.notifications.presentation import decision_message
from huohuo.research_partner.contact import ContactDecisionService
from huohuo.research_partner.models import EventEnvelope
from test_market_brief_basis import KnownCalendar, fixture


SCOPE = {'entity_id': 'SEC:CN:A:600879', 'exchange': 'SSE', 'operation': 'market_brief', 'period': 'post'}
AT = datetime.fromisoformat('2026-10-27T16:00:00+08:00')


class ResearchReminderConclusionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Repository(Path(tmp.name) / 'business.db')
        self.core = Mandates(self.repo, 'conclusion-fixture')
        self.addCleanup(self.core.store.close)
        self.seed_mandate(self.core, 'alice')

    def seed_mandate(self, core, principal):
        self.core, self.repo = core, core.repo
        self.core.service.calendar = KnownCalendar()
        self.core.entities.directory = lambda: {
            'status': 'ok', 'rows': [{'code': '600879', 'name': '航天电子'}], 'source': {'provider': 'fixture'},
        }
        resolved = self.core.entities.resolve(principal, 'fixture', '600879股票')
        confirmed = self.core.entities.confirm(
            principal, 'fixture', resolved['snapshot_id'], resolved['version'],
            {resolved['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'fixture',
        )
        self.core.notifications.save(principal, {'expected_revision': 0, 'enabled': True, 'channels': ['app'],
            'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        view = self.core.create(principal, {'request_key': 'brief-fixture', 'scope': SCOPE, 'goal': '盘后复盘量价、技术面和消息面',
            'contact_note': '仅应用内', 'session_id': 'fixture',
            'confirmation_id': confirmed['confirmations'][0]['confirmation_id'],
            'contact_rule': {'mode': 'scheduled_delivery', 'time': '23:59'}})
        self.mid = view['mandate']['mandate_id']

    def finish(self, key, *, failed=False, stale=False, sections=None):
        schedule = self.core.store.list_schedules(self.mid)[0]
        now = datetime.now(timezone.utc)
        with self.core.store.transaction():
            self.core.store.record_event(EventEnvelope(event_id=key, hook_type='schedule.due',
                producer='test-scheduler', occurred_at=now, observed_at=now, subject_ids=[SCOPE['entity_id']],
                payload={'schedule_id': schedule.schedule_id, 'instance_key': key, 'scheduled_at': now.isoformat(),
                         'mode': 'scheduled_delivery', 'mandate_id': self.mid, 'revision': 1}))
        at = AT + timedelta(minutes=6 if stale else 1 if failed else 0)
        self.repo.clock = at.timestamp
        self.core.tick()
        job = self.repo.claim('fixture')
        raw = fixture()
        quotes = raw['data']['quotes']['data']
        quotes['requested_codes'] = ['600879']
        quotes['items'][0].update(code='600879', price=13.95, previous_close=13.56, pct_change=2.88,
                                                        amount_yi=14.95, volume=107000000, turnover=3.23)
        for row, change in zip(raw['data']['indices']['data']['items'], (0.08, 2.88, 1.46, 3.20), strict=True):
            row['pct_change'] = change
        if sections is not None:
            raw['data'].update(brief_schema_version=2, **sections)
            raw['complete'] = False
        if failed:
            raw['data']['news'].update(status='unavailable', complete=False)
        basis = validate_brief_basis(raw, 'post', KnownCalendar(), now=AT)
        ev = self.repo.save_evidence(job['attempt_id'], job['lease_token'], {
            'status': basis['status'], 'scope': SCOPE, 'method': 'market_v1', 'basis': basis,
            'observed_at': AT.isoformat(), 'data_as_of': basis['as_of'],
            'source': 'market:market_brief', 'raw': raw, 'values': raw['data'], 'source_hash': digest(raw),
        })
        self.repo.finish(job['attempt_id'], job['lease_token'],
            {'status': 'failed', 'error': '本次来源不可用'} if failed else
            {'status': 'succeeded', 'scope': SCOPE, 'execution_id': job['execution_id'],
             'kind': 'explicit_due_reminder', 'summary': '个股涨 2.88%，弱于创业板整体', 'evidence_ids': [ev['evidence_id']],
             'judgements': {'notable_change': {'judgement': 'unknown', 'reason': '弱于创业板整体',
                                              'evidence_refs': [ev['evidence_id']]}}})
        with patch('huohuo.mandates.ContactDecisionService',
                   side_effect=lambda store: ContactDecisionService(store, now=lambda: at)):
            self.core.tick()
        job_id = self.core.store._connect().execute(
            'SELECT job_id FROM execution_jobs WHERE execution_id=?', (job['execution_id'],),
        ).fetchone()[0]
        return self.core.store.list_contact_decisions_for_job(job_id)[0].decision_id

    def test_exact_result_shared_by_delivery_and_detail_with_deterministic_comparison(self):
        delivered = self.finish('due-first')
        failed = self.finish('due-second', failed=True)
        notice = next(item for item in self.core.notifications.in_app('alice')['items']
                      if item.get('decision_id') == delivered)
        page = history_page(self.core, 'alice', self.mid, 'notifications', 'at', delivered)
        conclusion = page['decisions'][0]['research_conclusion']
        self.assertEqual(page['decisions'][0]['decision_id'], delivered)
        self.assertEqual((notice['title'], notice['body']), (conclusion['title'], conclusion['body']))
        self.assertEqual(decision_message(self.core.store, delivered), conclusion)
        for expected in ('收盘参考价 13.95 元', '跑赢创业板指 1.42 个百分点', '跑赢上证指数 2.80 个百分点',
                         '与深证成指持平', '跑输沪深300 0.32 个百分点', '缺少量比', '技术指标', '个股新闻'):
            self.assertIn(expected, notice['body'])
        self.assertNotIn('弱于创业板', notice['body'])
        latest = history_page(self.core, 'alice', self.mid, 'notifications')
        missing = next(d['research_conclusion'] for d in latest['decisions'] if d['decision_id'] == failed)
        self.assertIn('未完成', missing['body'])
        self.assertIn('新闻资料', missing['body'])
        self.assertNotIn('13.95', missing['body'])
        reminders = self.core.notifications.in_app('alice')['items']
        self.assertEqual([item['decision_id'] for item in reminders if item['kind'] == 'mandate'], [delivered])
        attention = next(item for item in reminders if item['kind'] == 'attention')
        history = history_page(self.core, 'alice', self.mid, 'research', 'at', attention['execution_id'])
        self.assertEqual(history['executions'][0]['research_conclusion'], missing)
        self.assertEqual(attention['body'], missing['body'])
        activity = history_page(self.core, 'alice', self.mid, 'activity')
        succeeded = next(row for row in activity['executions'] if row['status'] == 'succeeded')
        self.assertEqual(succeeded['result']['summary'], notice['body'])

    def test_expired_result_remains_readable_as_history_without_contact(self):
        decision = self.finish('due-stale', stale=True)
        page = history_page(self.core, 'alice', self.mid, 'notifications', 'at', decision)
        body = page['decisions'][0]['research_conclusion']['body']
        self.assertIn('跑赢创业板指 1.42 个百分点', body)
        self.assertIn('历史资料', body)
        self.assertEqual(self.core.notifications.in_app('alice')['items'], [])

    def test_partial_sections_still_deliver_same_conclusion_with_specific_gaps(self):
        from huohuo.market.contracts import envelope
        from huohuo.market.technical import fetch_technical
        from test_brief_technical import bars
        with patch('huohuo.market.technical.eastmoney', return_value=bars(20, end=AT.date())), \
             patch('huohuo.market.technical.baostock', return_value=[]), \
             patch('huohuo.market.technical.sina', return_value=[]):
            technical = fetch_technical({'code': '600879', 'lookback': 120}, reference_date=AT.date())
        decision = self.finish('partial-sections', sections={
            'technical': {'600879': technical},
            'news': envelope('brief_materials', {'coverage_version': 1, 'items': [], 'sources': [
                {'kind': 'announcements', 'code': '600879', 'complete': False, 'status': 'unavailable',
                 'reason': 'timeout'}, {'kind': 'market_news', 'complete': False}]}, complete=False),
            'directed_news': {'600879': envelope('news', {'failure_reason': 'timeout'}, status='unavailable', complete=False)}})
        notice = next(item for item in self.core.notifications.in_app('alice')['items'] if item.get('decision_id') == decision)
        conclusion = history_page(self.core, 'alice', self.mid, 'notifications', 'at', decision)['decisions'][0]['research_conclusion']
        self.assertEqual(notice['body'], conclusion['body'])
        for fact in ('收盘参考价 13.95 元', 'MA20', 'RSI14', '仅有 20 根', 'MACD', '个股新闻本次查询超时', '公司公告查询超时', '市场快讯覆盖不完整'):
            self.assertIn(fact, notice['body'])
        self.assertNotIn('缺少技术指标', notice['body'])
        self.assertNotIn('已整理', notice['body'])

    def test_news_empty_partial_and_headlines_have_distinct_meaning(self):
        from huohuo.notifications.brief_conclusion import _news
        from huohuo.market.contracts import envelope
        complete = envelope('sina+eastmoney', {'items': []}, status='empty', complete=True)
        self.assertIn('查询窗口内的条目为空', _news(complete)[0])
        partial = dict(complete, complete=False)
        self.assertIn('覆盖不足', _news(partial)[0])
        partial['data'] = {'items': [{'title': '公司公告标题', 'published_at': AT.isoformat()}]}
        rendered = '\n'.join(_news(partial))
        self.assertIn('来源覆盖不完整', rendered)
        self.assertIn('公司公告标题', rendered)
        self.assertIn('10-27 16:00', rendered)
        self.assertIn('影响待核实', rendered)
        partial['data'] = {'items': [], 'query_window': {'unknown_time_count': 2}}
        self.assertIn('2 条候选发布时间未知，已排除', _news(partial)[0])

    def test_long_external_conclusion_marks_truncation_and_keeps_exact_detail_link(self):
        from huohuo.notifications.presentation import external_message
        message = {'title': '平安银行 · 收盘复盘', 'body': '收盘参考价11.79元。' + '已核对事实及必要缺口。' * 80}
        target = {'mandate': self.mid, 'decision': 'DEC_exact'}
        payload = external_message(message, target, 'wecom', 'https://fixture.example')
        self.assertTrue(payload['content'].startswith('收盘参考价11.79元。'))
        self.assertIn('…', payload['content'])
        self.assertIn('decision=DEC_exact', payload['content'])
        self.assertIn('查看这次提醒', payload['content'])
