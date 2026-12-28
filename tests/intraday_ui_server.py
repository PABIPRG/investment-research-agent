"""仅供本地隔离的盘中委托浏览器验收。使用真实查询、执行、判断与 SQLite。"""
import json
import sys
import threading
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from huohuo import mandates, server as api
from huohuo.market.contracts import UNITS
from huohuo.data_plane import SinaTencentProvider
from huohuo.data_plane.agreements import command
from huohuo.data_plane.tasks import collect_attempt
from source_fixtures import grant
from test_source_agreements import RIGHTS
from unittest.mock import patch
from huohuo.research_partner.price_execution import run

config = json.loads(Path(sys.argv[1]).read_text())
assert config['provider'] == 'huohuo-test' and config['model'] == 'demo-fixture'
assert not Path(config['database']).exists(), '本验收只使用空白临时实例'
p = config['principal']
scope = {'entity_id': 'SEC:CN:A:600519', 'exchange': 'SSE', 'operation': 'market_quote'}
times = {'night': '18T19:27', 'calendar': '19T09:30', 'stale': '19T09:31', 'open': '19T09:32',
         'unchanged': '19T09:33', 'lunch': '19T11:30', 'afternoon': '19T13:00', 'reversal': '19T13:01'}
prices = {'stale': 102, 'open': 102, 'unchanged': 102, 'afternoon': 106, 'reversal': 102}


def reject_provider(*args, **kwargs):
    raise AssertionError('盘中委托验收禁止调用真实资料源')


class Fixture:
    def __init__(self, service):
        self.service, self.core = service, service.mandates
        self.repo = service.repo
        self.phase = 'night'
        self.calls = 0
        self.manual_done = False
        self.repo.clock = self.now
        # 决策时间、报价时间与本地投递时钟一致，仅启用空白实例的应用内记录。
        mandates.ContactDecisionService = partial(
            mandates.ContactDecisionService, now=lambda: datetime.fromtimestamp(self.now(), timezone.utc))
        self.core.notifications.save(p, {'expected_revision': 0, 'enabled': True, 'channels': ['app'],
                                         'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        registry = service.data_plane_registry
        service.market.now = self.stamp
        registry.register(SinaTencentProvider(quote_reader=self.quotes, calendar_factory=self.calendar))
        grant(registry, 'sina_tencent', p, rights=RIGHTS)
        self.core.entities.directory = lambda: {'status': 'ok', 'rows': [{'code': '600519', 'name': '贵州茅台'}],
                                                'source': {'provider': '合成目录'}}
        r = self.core.entities.resolve(p, 'uat', '600519股票行情')
        c = self.core.entities.confirm(p, 'uat', r['snapshot_id'], r['version'],
                                       {r['mentions'][0]['mention_id']: scope['entity_id']}, 'synthetic')
        item = self.core.create(p, {
            'request_key': 'synthetic-intraday', 'goal': '【合成验收】盘中检查价格达到 105 元时提醒我',
            'contact_note': '仅应用内', 'session_id': 'uat', 'scope': scope,
            'confirmation_id': c['confirmations'][0]['confirmation_id'],
            'contact_rule': {'mode': 'condition', 'condition': {'type': 'numeric', 'metric': 'price',
                             'operator': '>=', 'threshold': 105}, 'notify_on': 'level', 'cooldown_minutes': 0}})
        self.mid = item['mandate']['mandate_id']
        target, = command(registry, p, {'action': 'inventory'})['targets']
        assert target['id'] == self.mid and {n['capability'] for n in target['needs']} == {'quote_snapshot', 'trading_calendar'}
        bindings = []
        for need in target['needs']:
            primary = next(x for x in need['options'] if x['connection_id'] == 'sina_tencent' and x['available'])
            bindings.append({'key': need['key'], 'primary': {k: primary[k] for k in ('connection_id','upstream','revision')}})
        preview = command(registry,p,dict(action='preview',operation='bind',session_id='uat',
                                           target=target['key'],version=target['version'],bindings=bindings))
        command(registry,p,dict(action='commit',session_id='uat',confirmation=preview['confirmation']))
        self.advance('night')
        selected = dict(scope, operation='quote_snapshot')
        self.once = self.repo.create(p, 'manual-fixture', selected, '合成单次报价查询')['execution_id']
        job = self.repo.claim('one-shot')
        assert job['execution_id'] == self.once
        with patch('huohuo.research.utc_now', self.stamp):
            ev = collect_attempt(service, job, job['attempt_id'], job['lease_token'])
        self.repo.finish(job['attempt_id'], job['lease_token'], {'status': 'succeeded', 'scope': selected,
                         'execution_id': self.once, 'summary': '合成单次报价结果', 'evidence_ids': [ev['evidence_id']]})

    def now(self):
        return datetime.fromisoformat('2025-12-' + times[self.phase]).replace(
            tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()

    def stamp(self):
        return datetime.fromtimestamp(self.now(), timezone.utc).isoformat()

    def calendar(self):
        if self.phase == 'calendar':
            raise ValueError('合成日历不可用')
        return SimpleNamespace(refresh=lambda: {'trading_days': ['2025-12-18', '2025-12-19', '2025-12-22']})

    def quotes(self, codes, *, indices):
        assert not indices and codes == ['600519']
        manual = self.phase == 'night' and hasattr(self, 'once') and not self.manual_done
        if manual:
            self.manual_done = True
        else:
            assert self.phase in prices
            self.calls += 1
        stamp = datetime.fromtimestamp(self.now() - (181 if self.phase == 'stale' else 0), timezone.utc).isoformat()
        return [dict(code='600519', name='合成股票', price=99 if manual else prices[self.phase],
                     previous_close=98, source='sina', currency='CNY', time_known=True, as_of=stamp, units=dict(UNITS))]

    def seed_search(self):
        # 一只证券下的不同条件。以实际翻页位置选出验收目标，不假设同一时间戳的排序。
        for n in range(50):
            session = f"search-{n}"
            result = self.core.entities.resolve(p, session, '600519股票行情')
            receipt = self.core.entities.confirm(p, session, result['snapshot_id'], result['version'],
                {result['mentions'][0]['mention_id']: scope['entity_id']}, 'synthetic')
            self.core.create(p, {
                'request_key': f'synthetic-search-{n}', 'session_id': session,
                'goal': '分批关注持仓变化', 'contact_note': '仅应用内', 'scope': scope,
                'confirmation_id': receipt['confirmations'][0]['confirmation_id'],
                'contact_rule': {'mode': 'condition', 'condition': {'type': 'numeric',
                                 'metric': 'price', 'operator': '>=', 'threshold': 201 + n}}})
        first = self.core.list(p, summary=True)
        assert len(first['items']) == 50 and first['next_cursor']
        last, = self.core.list(p, summary=True, cursor=first['next_cursor'])['items']
        return {'threshold': last['effective_rule']['condition']['threshold']}

    def advance(self, phase):
        if phase == 'search':
            return self.seed_search()
        assert phase in times
        self.phase = phase
        before = self.calls
        scanned = self.core.sources.discover()
        self.core.tick()
        if phase in ('night', 'lunch', 'calendar'):
            assert self.calls == before and self.repo.claim('idle') is None
            assert scanned['status'] == 'calendar_unavailable' if phase == 'calendar' else not scanned['checked']
        if phase in ('open', 'unchanged', 'afternoon', 'reversal'):
            assert scanned['status'] == 'ok'
            for _ in range(4):
                job = self.repo.claim('intraday')
                if not job:
                    break
                run(self.service, job['attempt_id'], job['lease_token'])
                self.core.tick()
            else:
                raise AssertionError('报价任务没有收敛')
        view = self.core.get(p, self.mid)
        expected = 1 if phase in ('afternoon', 'reversal') else 0
        assert [(n['channel'], n['status']) for n in view['notifications']] == [('app', 'delivered')] * expected
        assert len(view['executions']) == len(view['results']) == len(view['decisions']) == len(view['evidence'])
        return {'state': view['monitoring']['state'], 'calls': self.calls,
                'appReminders': len(view['notifications']),
                'prices': [r['structured_result']['price_snapshot']['price'] for r in reversed(view['results'])],
                'ids': [x['execution_id'] for x in view['executions']],
                'statuses': [x['status'] for x in view['executions']]}


api.collect = api.search_securities = reject_provider
post = api.Handler.do_POST


def fixture_post(handler):
    if handler.path != '/fixture/intraday':
        return post(handler)
    try:
        handler.authorized('user')
        return handler.reply(200, handler.server.fixture.advance(handler.body()['phase']))
    except PermissionError:
        return handler.reply(401, {'error': 'invalid credentials'})


api.Handler.do_POST = fixture_post
with patch('requests.sessions.Session.send', side_effect=reject_provider), api.Service(config, researcher=reject_provider) as service:
    service.fixture = Fixture(service)

    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()

    threading.Thread(target=lifetime, daemon=True).start()
    print('ready', flush=True)
    service.serve_forever(poll_interval=.1)
