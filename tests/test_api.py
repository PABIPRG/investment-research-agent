import json
import tempfile
import threading
import unittest
import http.client
from pathlib import Path

from huohuo.server import Service


SCOPE = {"entity_id": "SEC:CN:A:600519", "exchange": "SSE", "operation": "quote_snapshot"}


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.legacy_sample = Path(self.temp.name) / "resources.json"
        self.service = Service({"resource_admission_file": str(self.legacy_sample), "release_digest": "fixture",
                                "host": "127.0.0.1", "port": 0, "principal": "owner", "user_token": "user-secret",
                                "worker_token": "worker-secret", "database": str(Path(self.temp.name) / "test.db")},
                               researcher=lambda scope: {"scope": scope, "status": "ok", "values": {"price": "12.1"}})
        # Keep the real HTTP lifecycle without a half-second shutdown wait per fixture.
        self.thread = threading.Thread(target=self.service.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.service.server_port}"

    def tearDown(self):
        self.service.shutdown()
        self.service.server_close()
        self.thread.join()
        self.service.mandates.store.close()
        self.temp.cleanup()

    def call(self, path, body=None, token="user-secret", headers=None):
        # Newer urllib overwrites a supplied Host. Send raw HTTP headers so this test actually reaches the boundary it asserts.
        connection = http.client.HTTPConnection('127.0.0.1', self.service.server_port, timeout=5)
        try:
            connection.request('GET' if body is None else 'POST', path,
                body=None if body is None else json.dumps(body).encode(),
                headers={"Authorization":"Bearer " + token,"Content-Type":"application/json",**(headers or {})})
            with connection.getresponse() as response:
                return response.status, json.load(response)
        finally:
            connection.close()

    def test_mandate_preflight_uses_user_auth_and_returns_committed_receipt_only(self):
        entities = self.service.mandates.entities
        entities.directory = lambda: dict(status='ok', rows=[dict(code='600519', name='贵州茅台')],
                                          source={'provider': 'fixture'})
        r = entities.resolve('owner', 'chat', '600519股票')
        c = entities.confirm('owner', 'chat', r['snapshot_id'], r['version'],
                             {r['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'answer')
        body = dict(session_id='chat', confirmation_id=c['confirmations'][0]['confirmation_id'],
                    source_message_ref='turn:7', request_key='chat:first-call', goal='仅测试', scope=SCOPE,
                    contact_note='本地查看')
        path = '/mandates/preflight'
        self.assertEqual(self.call(path, body, token='worker-secret')[0], 403)
        self.assertEqual(self.call(path, dict(body, confirmation_id='forged'))[0], 400)
        self.assertEqual(self.call(path, body), (200, {'status': 'ready'}))
        self.assertEqual(self.call('/mandates')[1]['items'], [])
        status, saved = self.call('/mandates', body)
        self.assertEqual(status, 201)
        status, replay = self.call(path, dict(body, request_key='chat:next-call'))
        self.assertEqual((status, replay['status']), (200, 'saved'))
        self.assertEqual(replay['data']['mandate'], saved['mandate'])
        self.assertEqual(len(self.call('/mandates')[1]['items']), 1)

    def test_execution_history_query_is_bounded_and_owner_only(self):
        for i in range(53):
            item=self.service.repo.create('owner','page-'+str(i),SCOPE,'history')
            self.service.repo.command('owner',item['execution_id'],'cancel',item['execution_id'],1)
        status,first=self.call('/executions?status=cancelled')
        self.assertEqual(status,200)
        self.assertEqual(len(first['executions']),50)
        status,last=self.call('/executions?status=cancelled&before='+first['next_cursor'])
        self.assertEqual((status,len(last['executions']),last['has_more']),(200,3,False))
        self.assertEqual(self.call('/executions?category=once&status=cancelled&before='+first['next_cursor']), (200,last))
        for query in ('category=unknown', 'category=', 'category=once&category=once'):
            self.assertEqual(self.call('/executions?' + query)[0], 400)
        self.assertEqual(self.call('/executions?status=cancelled',token='worker-secret')[0],403)
        for path in ['/executions?status=bad','/executions?status=failed&status=cancelled','/executions?before=bad','/executions?url=http://evil','/executions?status=','/health?status=failed']:
            self.assertEqual(self.call(path)[0],400,path)

    def test_account_is_owner_authenticated_read_and_empty_values_are_zero(self):
        from unittest.mock import Mock
        self.service.market.query=Mock(side_effect=AssertionError('empty account must not query market'))
        self.assertEqual(self.call('/investment/account',token='worker-secret')[0],403)
        before=self.call('/investment')[1]
        status,value=self.call('/investment/account')
        self.assertEqual(status,200)
        self.assertEqual(value['holdings_count'],0)
        self.assertEqual(value['market_value']['value'],0)
        self.assertEqual(self.call('/investment')[1],before)
        self.service.market.query.assert_not_called()

    def test_legacy_resource_snapshot_and_running_job_do_not_gate_interactive_use(self):
        import time
        from datetime import datetime, timezone
        from unittest.mock import Mock, patch
        from huohuo.market.service import MarketData
        from test_account_valuation import facts, position, Market

        now = time.time()
        self.legacy_sample.write_text(json.dumps({
            'format': 1, 'principal': 'owner', 'releaseDigest': 'fixture',
            'status': 'blocked', 'allowHeavy': False, 'sampledAt': now, 'validUntil': now + 20,
        }))
        self.create()
        self.assertEqual(self.claim()['status'], 'running')

        with patch('huohuo.server.search_securities', return_value={'status':'ok','candidates':[{'code':'600519','name':'贵州茅台'}]}):
            status, result = self.call('/entities/search', {'query':'贵州茅台'})
            self.assertEqual(status, 200)
            self.assertEqual(result['candidates'][0]['code'], '600519')
        self.service.research_tools.run = Mock(return_value={'status':'ok'})
        self.assertEqual(self.call('/research-tools/run', {
            'session_id':'fixture','call_id':'tool','tool_id':'fixture','arguments':{},
        }), (200, {'status':'ok'}))

        self.service.investment.read = Mock(return_value={**facts([position()]), 'watchlist': [{'ticker': '600519'}]})

        def quotes(request):
            result = Market().query(request)
            for row in result['data']['items']:
                row['as_of'] = datetime.now(timezone.utc).isoformat()
            return result

        provider = Mock(side_effect=quotes)
        self.service.market = MarketData(provider)
        self.assertEqual(self.call('/investment/account', token='worker-secret')[0], 403)
        status, account = self.call('/investment/account')
        self.assertEqual(status, 200)
        self.assertEqual(account['holding_cost']['value'], 1000)
        self.assertEqual(account['market_value']['value'], 1200)
        self.assertEqual(account['holdings_count'], 1)
        self.assertEqual(account['watchlist_count'], 1)
        provider.assert_called_once()

    def test_security_search_auth_and_read_only(self):
        from unittest.mock import patch
        from huohuo.research_entities.security_search import reset_cache
        from test_batch_stock_confirmation import exchange_rows
        reset_cache()

        stocks = [{"code":"002518","name":"科士达"}, {"code":"000002","name":"万科Ａ"}]
        funds = [{"基金代码":"000002", "基金简称":"合成同码基金"}]
        with patch("huohuo.research_entities.security_search.suggest", side_effect=TimeoutError()), \
             patch("huohuo.research_entities.security_search.load_catalog", return_value=stocks), \
             patch("huohuo.research_entities.security_search.load_exchange_catalog", side_effect=exchange_rows) as exchanges, \
             patch("huohuo.research_entities.security_search.load_fund_catalog", return_value=funds) as load:
            self.assertEqual(403,self.call("/entities/search", {"query":"科士达"},token="worker-secret")[0])
            load.assert_not_called()
            exchanges.assert_not_called()
            status,result=self.call("/entities/search", {"query":"科士达"})
            self.assertEqual(200,status)
            self.assertEqual("002518",result["candidates"][0]["code"])
            self.assertTrue(result["requires_confirmation"])
            status,result=self.call("/entities/search", {"query":"000002"},
                                    headers={"X-Huohuo-Directory-Mode":"suggest"})
            self.assertEqual(200,status)
            self.assertEqual([(r["kind"], r["instrument_key"]) for r in result["candidates"]],
                             [("fund", None), ("stock", "SZSE:000002")])
            self.assertEqual(result["coverage"], "partial")
            for code, key in (("835185","BSE:920185"),("1211.HK","HKEX:01211")):
                status, result = self.call("/entities/search", {"query":code})
                self.assertEqual(status,200)
                self.assertEqual(result["candidates"][0]["instrument_key"],key)
            self.assertEqual(exchanges.call_count,2)
            load.assert_called_once()
            self.assertEqual([],self.call("/mandates")[1]["items"])
            self.assertEqual([],self.call("/executions")[1]["executions"])
            self.assertEqual(400,self.call("/entities/search", {"query":"科士达","url":"https://evil.invalid"})[0])
        reset_cache()

    def test_risk_questionnaire_uses_user_api_and_persistent_preview_receipt(self):
        status, facts = self.call('/investment')
        self.assertEqual(status, 200)
        body = {'command': 'risk_profile', 'payload': {'tier': 'quick', 'answers': [
            {'qid': q['qid'], 'option': 2} for q in facts['risk_questionnaire']['quick']]}}
        self.assertEqual(self.call('/investment/preview', body, token='worker-secret')[0], 403)
        status, p = self.call('/investment/preview', body)
        self.assertEqual(status, 200)
        self.assertEqual(self.call('/investment')[1]['version'], 0)
        commit = {'preview_id': p['preview_id'], 'request_key': p['preview_id']}
        status, result = self.call('/investment/commit', commit)
        self.assertEqual(status, 200)
        self.assertEqual(result['facts']['risk_profile']['score'], 9)
        receipt = self.call('/investment/previews/' + p['preview_id'])[1]['receipt']
        self.assertEqual(receipt, result)
        self.assertEqual(self.call('/investment/commit', commit)[1], result)
        self.assertEqual(self.call('/investment')[1]['holdings_status'], 'not_recorded')
        self.assertEqual(self.call('/mandates')[1]['items'], [])

    def create(self):
        status, job = self.call("/executions", {"request_key": "create", "scope": SCOPE, "question": "查看当前报价"})
        self.assertEqual(201, status)
        return job

    def claim(self):
        status, attempt = self.call("/worker/claim", {"worker_id": "test-worker", "admission_policy": "hook-model-gate-v1"}, token="worker-secret")
        self.assertEqual(200, status)
        return attempt

    def test_identity_origin_and_role_boundaries(self):
        self.assertEqual(403, self.call("/health", token="bad")[0])
        self.assertEqual(403, self.call("/health", headers={"Origin": "https://attacker.invalid"})[0])
        self.assertEqual(403, self.call("/health", headers={"Host": "attacker.invalid"})[0])
        self.assertEqual(403, self.call("/worker/claim", {"worker_id": "fake"})[0])
        self.assertEqual(400, self.call("/executions", {"request_key": "k", "scope": SCOPE, "question": "q", "principal": "another"})[0])

    def test_recent_executions_are_bounded_and_principal_scoped(self):
        self.service.repo.create("another", "private", SCOPE, "不可见任务")
        self.assertEqual([], self.call("/executions")[1]["executions"])
        job = self.create()
        status, page = self.call("/executions")
        self.assertEqual(200, status)
        self.assertEqual([job], page["executions"])
        self.assertEqual(50, page["limit"])
        self.assertEqual(403, self.call("/executions", token="worker-secret")[0])

    def test_real_api_receipt_evidence_and_success(self):
        from source_fixtures import quotes
        quotes(self.service)
        job, attempt = self.create(), self.claim()
        attempt_path = "/worker/attempts/" + attempt["attempt_id"]
        headers = {"X-Attempt-Token": attempt["lease_token"]}
        self.assertEqual(200, self.call(attempt_path + "/runtime", {"session_id": "s", "message_id": "m"}, "worker-secret", headers)[0])
        status, evidence = self.call("/attempts/" + attempt["attempt_id"] + "/research", {}, attempt["lease_token"])
        self.assertEqual(200, status)
        result = {"status": "succeeded", "execution_id": job["execution_id"], "scope": SCOPE,
                  "evidence_ids": [evidence["evidence_id"]], "summary": "已取得报价证据"}
        first = self.call(attempt_path + "/finish", result, "worker-secret", headers)
        self.assertEqual(200, first[0])
        self.assertEqual("succeeded", first[1]["status"])
        self.assertEqual(result, first[1]["result"])
        self.assertEqual(first, self.call(attempt_path + "/finish", result, "worker-secret", headers))
        events = self.call("/executions/" + job["execution_id"] + "/events")[1]
        self.assertIn("runtime.accepted", [event["kind"] for event in events])
        self.assertEqual(409, self.call("/attempts/" + attempt["attempt_id"] + "/research", {}, attempt["lease_token"])[0])

    def test_scope_cannot_be_replaced_and_capability_cannot_finish(self):
        self.create()
        attempt = self.claim()
        base = "/attempts/" + attempt["attempt_id"]
        self.assertEqual(400, self.call(base + "/research", {"scope": SCOPE}, attempt["lease_token"])[0])
        self.assertEqual(403, self.call("/worker" + base + "/finish", {"status": "failed", "error": "x"}, attempt["lease_token"])[0])

    def test_cancellation_during_collection_rejects_late_evidence(self):
        from source_fixtures import quotes
        job, attempt = self.create(), self.claim()
        def collect(codes,indices):
            self.service.repo.command("owner", job["execution_id"], "cancel", "cancel", attempt["revision"])
            return [{"source":"sina","code":codes[0],"price":10,"previous_close":9}]
        quotes(self.service,collect)
        self.assertEqual(409, self.call("/attempts/" + attempt["attempt_id"] + "/research", {}, attempt["lease_token"])[0])
        self.assertEqual([], self.service.repo.evidence("owner", job["execution_id"]))

    def test_investment_preview_read_is_user_scoped_and_reconciles(self):
        status,p=self.call('/investment/preview',{'command':'holding','payload':{'ticker':'513130','name':'合成ETF','quantity':1000,'cost_price':None,'effective_at':'2026-01-01T00:00:00+08:00','reason':'期初快照'}})
        self.assertEqual(status,200)
        path='/investment/previews/'+p['preview_id']
        self.assertEqual(self.call(path,token='worker-secret')[0],403)
        self.assertEqual(self.call(path,token='bad')[0],403)
        self.assertEqual(self.call(path)[1]['after']['holdings'][0]['quantity_unit'],'份')
        saved=self.call('/investment/commit',{'preview_id':p['preview_id'],'request_key':p['preview_id']})[1]
        self.assertEqual(self.call(path)[1]['receipt'],saved)

    def test_discussion_subject_confirmation_is_authenticated_grouped_and_persistent(self):
        self.service.mandates.entities.directory=lambda:{'status':'ok','rows':[{'code':'000001','name':'平安银行'}],'source':{'provider':'fixture'}}
        body={'session_id':'group-http','query':'平安银行 000001 行情'}
        self.assertEqual(self.call('/entities/resolve',body,token='worker-secret')[0],403)
        status,r=self.call('/entities/resolve',body)
        self.assertEqual(status,200);self.assertEqual(len(r['discussion_subjects']),1)
        g=r['discussion_subjects'][0]
        answer={'session_id':'group-http','snapshot_id':r['snapshot_id'],'version':r['version'],'choices':{g['subject_id']:'SEC:CN:A:000001'},'source_call':'native-http'}
        self.assertEqual(self.call('/entities/confirm',answer|{'session_id':'other'})[0],400)
        self.assertEqual(self.call('/entities/confirm',answer|{'choices':{g['subject_id']:'CO:CN:A:000001'}})[0],400)
        status,saved=self.call('/entities/confirm',answer)
        self.assertEqual(status,200);self.assertEqual(len(saved['confirmations']),1)
        self.assertEqual(self.call('/entities/confirm',answer)[1],saved)
        again=self.call('/entities/resolve',body|{'query':'000001行情'})[1]
        self.assertFalse(again['requires_confirmation'])
        self.assertEqual(again['discussion_subjects'][0]['confirmation']['confirmation_id'],saved['confirmations'][0]['confirmation_id'])
        self.assertEqual(self.call('/mandates')[1]['items'],[])


if __name__ == "__main__":
    unittest.main()
