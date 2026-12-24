"""仅给新建的受控聊天验收实例提供合成指数行情，走实际解析、检查与站内提醒。"""
from datetime import datetime, timedelta, timezone
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from huohuo import mandates
from huohuo.data_plane import SinaTencentProvider
from source_fixtures import grant
from test_source_agreements import RIGHTS
from huohuo.research_partner.price_execution import run


class IndexFixture:
    samples = {'stale': ('09:30', 3490), 'first': ('09:31', 3490), 'hold': ('09:32', 3485),
               'leave': ('10:34', 3510), 'again': ('10:35', 3500), 'revision': ('10:36', 3480)}

    def __init__(self, service):
        self.service, self.core, self.repo = service, service.mandates, service.repo
        self.principal = service.config['principal']
        self.phase = None
        registry = service.data_plane_registry
        grant(registry, 'sina_tencent', self.principal, rights=RIGHTS)
        registry.register(SinaTencentProvider(quote_reader=self.quote, calendar_factory=self.calendar))
        service.market.now = lambda: datetime.fromtimestamp(self.now(), timezone.utc).isoformat()
        self.core.notifications.save(self.principal, {'expected_revision': 0, 'enabled': True,
                                    'channels': ['app'], 'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        day = datetime.now(ZoneInfo('Asia/Shanghai')).date() + timedelta(days=1)
        while day.weekday() >= 5:
            day += timedelta(days=1)
        self.day = day.isoformat()

    def now(self):
        return datetime.fromisoformat(self.day + 'T' + self.samples[self.phase][0]).replace(
            tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()

    def calendar(self):
        day = datetime.fromisoformat(self.day).date()
        return SimpleNamespace(refresh=lambda: {'trading_days': [
            (day + timedelta(days=i)).isoformat() for i in (-1, 0, 1)]})

    def quote(self, codes, *, indices):
        assert indices and codes == ['000001']
        epoch = self.now() - (181 if self.phase == 'stale' else 0)
        return [dict(code='000001', name='上证指数', source='sina',
                     index_id='INDEX:SSE:000001', source_symbol='sh000001',
                     time_known=True, units={'price':'point'}, price=self.samples[self.phase][1],
                     as_of=datetime.fromtimestamp(epoch, timezone.utc).isoformat())]

    def advance(self, phase):
        assert phase in self.samples
        if self.phase is None:
            views = self.core.list(self.principal)['items']
            assert len(views) == 2
            index, = [v for v in views if v['revision']['scope']['entity_id'] == 'INDEX:SSE:000001']
            stock, = [v for v in views if v['revision']['scope']['entity_id'] == 'SEC:CN:A:002518']
            assert index['source_agreement']['status'] == 'ready'
            self.mid = index['mandate']['mandate_id']
            self.core.command(self.principal, stock['mandate']['mandate_id'], 'pause',
                              dict(expected_revision=1, expected_generation=0, request_key='isolate-stock'))
            self.repo.clock = self.now
            mandates.ContactDecisionService = partial(
                mandates.ContactDecisionService, now=lambda: datetime.fromtimestamp(self.now(), timezone.utc))
        self.phase = phase
        with patch('huohuo.research_partner.market_sources.datetime', wraps=datetime) as clock:
            clock.now.return_value = datetime.fromtimestamp(self.now(), timezone.utc)
            scan = self.core.sources.discover()
        assert scan['checked']
        self.core.tick()
        for _ in range(3):
            job = self.repo.claim('synthetic-index')
            if not job:
                break
            assert job['scope']['entity_id'] == 'INDEX:SSE:000001'
            run(self.service, job['attempt_id'], job['lease_token'])
            self.core.tick()
        else:
            raise AssertionError('委托未收敛')
        view = self.core.get(self.principal, self.mid)
        assert all(n['channel'] == 'app' and n['status'] == 'delivered' for n in view['notifications'])
        return {'state': view['monitoring']['state'], 'sent': len(view['notifications']),
                'points': [r['structured_result']['price_snapshot']['price'] for r in reversed(view['results'])],
                'decisions': [d['condition_result'] for d in view['decisions']],
                'revision': view['mandate']['current_revision']}


def install(api, config):
    assert config['provider'] == 'huohuo-test' and config['model'] == 'demo-fixture'
    assert config['host'] == '127.0.0.1' and not Path(config['database']).exists()
    patch('requests.sessions.Session.send', side_effect=AssertionError('不调用真实行情')).start()
    post = api.Handler.do_POST

    def fixture_post(handler):
        if handler.path != '/fixture/index':
            return post(handler)
        try:
            handler.authorized('user')
            return handler.reply(200, handler.server.fixture.advance(handler.body()['phase']))
        except PermissionError:
            return handler.reply(401, {'error': 'invalid credentials'})

    api.Handler.do_POST = fixture_post
