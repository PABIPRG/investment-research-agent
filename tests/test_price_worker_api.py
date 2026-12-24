"""真实HTTP分派，合成来源；内部接口不能靠客户端标记越权。"""
import unittest
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo
import test_api as fixtures
from test_market_integration import Market, SCOPE


class PriceWorkerApi(unittest.TestCase):
    setUp = fixtures.ApiTests.setUp
    tearDown = fixtures.ApiTests.tearDown
    call = fixtures.ApiTests.call

    def test_claim_routes_formal_price_and_endpoint_checks_capability(self):
        core = self.service.mandates
        core.sources.quote_window = lambda now: 'open'
        core.entities.directory = lambda: {'status': 'ok', 'rows': [{'code': '600519', 'name': '贵州茅台'}], 'source': {'provider': 'synthetic'}}
        self.service.market.query = Market().query
        r = core.entities.resolve('owner', 'test', '600519行情')
        c = core.entities.confirm('owner', 'test', r['snapshot_id'], r['version'], {r['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'synthetic')
        core.create('owner', {'request_key': 'create-price-api', 'scope': SCOPE, 'goal': '合成到价提醒', 'contact_note': '仅应用内', 'session_id': 'test',
                             'confirmation_id': c['confirmations'][0]['confirmation_id'], 'contact_rule': {'mode': 'condition', 'condition': {'type': 'numeric', 'metric': 'price', 'operator': '>', 'threshold': 100}}})
        self.assertEqual(self.call('/worker/claim', {'worker_id':'api-test','admission_policy':'hook-model-gate-v1'},'worker-secret'),(200,None))
        self.assertEqual(self.call('/data-plane/providers')[1]['pending']['mandates'],1)
        for summary in (True,False):
            item = core.list("owner",summary=summary)["items"][0]
            self.assertFalse(item["monitoring"]["enabled"])
            self.assertEqual(item["monitoring"]["status"],"waiting_for_binding")
            self.assertIn("资料源",item["monitoring"]["detail"])
        # Keep the protocol regression below on the isolated legacy core with its fake source.
        core.store.source_gateway = None
        status, job = self.call('/worker/claim', {'worker_id': 'api-test', 'admission_policy': 'hook-model-gate-v1'}, 'worker-secret')
        self.assertEqual(status, 200); self.assertTrue(job['price_rule'])
        path = '/worker/attempts/'+job['attempt_id']+'/price-run'
        self.assertEqual(self.call(path, {}, 'user-secret', {'X-Attempt-Token': job['lease_token']})[0], 403)
        self.assertEqual(self.call(path, {}, 'worker-secret', {'X-Attempt-Token': 'forged'})[0], 409)
        first = self.call(path, {}, 'worker-secret', {'X-Attempt-Token': job['lease_token']})
        self.assertEqual(first[0], 200, first); self.assertEqual(first[1]['status'], 'succeeded')
        self.assertEqual(first, self.call(path, {}, 'worker-secret', {'X-Attempt-Token': job['lease_token']}))
        self.call('/executions', {'request_key': 'unbound-price-api', 'scope': SCOPE, 'question': '仅当场研究'})
        _, other = self.call('/worker/claim', {'worker_id': 'api-test', 'admission_policy': 'hook-model-gate-v1'}, 'worker-secret')
        self.assertNotIn('price_rule', other)
        self.assertEqual(self.call('/worker/attempts/'+other['attempt_id']+'/price-run', {}, 'worker-secret', {'X-Attempt-Token': other['lease_token']})[0], 400)

    def test_break_between_model_submission_and_tool_request_prevents_fetch_but_allows_independent_query(self):
        core = self.service.mandates
        now = datetime(2025, 12, 18, 11, 29, 59, tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()
        self.service.repo.clock = lambda: now
        core.service.calendar = SimpleNamespace(is_trading_day=lambda _: True)
        core.entities.directory = lambda: {'status': 'ok', 'rows': [{'code': '600519', 'name': '贵州茅台'}],
                                            'source': {'provider': 'synthetic'}}
        r = core.entities.resolve('owner', 'test', '600519行情')
        c = core.entities.confirm('owner', 'test', r['snapshot_id'], r['version'],
                                  {r['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'synthetic')
        scope = dict(SCOPE, operation='quote_snapshot')
        core.create('owner', {'request_key': 'before-lunch', 'scope': scope, 'goal': '合成盘中委托',
                    'contact_note': '仅应用内', 'session_id': 'test',
                    'confirmation_id': c['confirmations'][0]['confirmation_id']})
        claim = {'worker_id': 'api-test', 'admission_policy': 'hook-model-gate-v1'}
        self.assertEqual(self.call('/worker/claim', claim, 'worker-secret'), (200, None))
        self.assertEqual(self.call('/data-plane/providers')[1]['pending']['mandates'], 1)
        # The injected calendar/researcher below exercise the standalone HTTP
        # protocol. Bound requests are covered by the approved intraday tests.
        core.store.source_gateway = None
        _, job = self.call('/worker/claim', claim, 'worker-secret')
        _, decision = self.call('/worker/attempts/'+job['attempt_id']+'/model-admission',
                                {'phase': 'submit'}, 'worker-secret', {'X-Attempt-Token': job['lease_token']})
        self.assertEqual(decision['mode'], 'model')
        now += 1
        calls = []
        self.service.researcher = lambda sc: calls.append(sc) or {'scope': sc, 'status': 'unavailable'}
        status, doc = self.call('/attempts/'+job['attempt_id']+'/research', {}, job['lease_token'])
        self.assertEqual((status, doc['status'], doc['reason']), (200, 'unavailable', 'intraday_waiting_open'))
        self.assertFalse(calls)
        self.assertIsNone(self.call('/worker/claim', claim, 'worker-secret')[1])
        manual = self.service.repo.create('owner', 'manual-during-lunch', scope, '合成主动查询')
        _, other = self.call('/worker/claim', claim, 'worker-secret')
        self.assertEqual(other['execution_id'], manual['execution_id'])
        self.assertEqual(self.call('/attempts/'+other['attempt_id']+'/research', {}, other['lease_token'])[0], 200)
        self.assertEqual(calls, [scope])
