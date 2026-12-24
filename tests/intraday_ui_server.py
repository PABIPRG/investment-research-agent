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
from huohuo.research import snapshot
from huohuo.research_partner.market_sources import collect_market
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
        self.repo.clock = self.now
        # 决策时间、报价时间与本地投递时钟一致，仅启用空白实例的应用内记录。
        mandates.ContactDecisionService = partial(
            mandates.ContactDecisionService, now=lambda: datetime.fromtimestamp(self.now(), timezone.utc))
        self.core.notifications.save(p, {'expected_revision': 0, 'enabled': True, 'channels': ['app'],
                                         'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        service.calendar = self.core.service.calendar = SimpleNamespace(
            is_trading_day=lambda day: None if self.phase == 'calendar' else True)
        self.core.market = service.market = self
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
        self.advance('night')
        selected = dict(scope, operation='quote_snapshot')
        self.once = self.repo.create(p, 'manual-fixture', selected, '合成单次报价查询')['execution_id']
        job = self.repo.claim('one-shot')
        assert job['execution_id'] == self.once
        document = snapshot(selected, lambda _: ({'data': {'diff': [
            {'f12': '600519', 'f2': 99, 'f18': 98, 'f124': int(self.now())}]}}, 'https://example.invalid/quote'))
        ev = self.repo.save_evidence(job['attempt_id'], job['lease_token'], document)
        self.repo.finish(job['attempt_id'], job['lease_token'], {'status': 'succeeded', 'scope': selected,
                         'execution_id': self.once, 'summary': '合成单次报价结果', 'evidence_ids': [ev['evidence_id']]})

    def now(self):
        return datetime.fromisoformat('2025-12-' + times[self.phase]).replace(
            tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()

    def query(self, request):
        assert self.phase in prices
        assert request == {'operation': 'quotes', 'codes': ['600519']}
        self.calls += 1
        stamp = datetime.fromtimestamp(self.now() - (181 if self.phase == 'stale' else 0), timezone.utc).isoformat()
        row = dict(code='600519', name='合成股票', price=prices[self.phase],
                   time_known=True, as_of=stamp, units=dict(UNITS))
        return dict(source='合成报价', status='ok', stale=False, complete=True,
                    as_of=stamp, warnings=[], data={'items': [row]})

    def advance(self, phase):
        assert phase in times
        self.phase = phase
        before = self.calls
        scanned = self.core.sources.discover()
        self.core.tick()
        if phase in ('night', 'lunch', 'calendar'):
            assert not scanned['checked'] and self.calls == before and self.repo.claim('idle') is None
        if phase in ('open', 'unchanged', 'afternoon', 'reversal'):
            assert scanned['status'] == 'ok'
            for _ in range(4):
                job = self.repo.claim('intraday')
                if not job:
                    break
                run(self.service, job['attempt_id'], job['lease_token'],
                    loader=lambda sc: collect_market(sc, self))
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
with api.Service(config, researcher=reject_provider) as service:
    service.fixture = Fixture(service)

    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()

    threading.Thread(target=lifetime, daemon=True).start()
    print('ready', flush=True)
    service.serve_forever(poll_interval=.1)
