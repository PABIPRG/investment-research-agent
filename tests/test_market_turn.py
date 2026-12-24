"""One conversation can narrow its venues or change its mind during an active quote."""
from datetime import datetime, timezone
from threading import Event, Thread
from contextlib import ExitStack
from unittest.mock import patch
import unittest

import test_api
from source_fixtures import quotes
from test_entity_confirmation import ROWS
from test_source_delivery import RIGHTS
from huohuo.market.quotes import exchange_metadata


class MarketTurn(unittest.TestCase):
    call = test_api.ApiTests.call
    tearDown = test_api.ApiTests.tearDown

    def setUp(self):
        test_api.ApiTests.setUp(self)
        self.calls = []
        self.started, self.release = Event(), Event()
        self.release.set()
        self.service.mandates.entities.directory = lambda: dict(
            status='ok', rows=ROWS, source={'provider':'synthetic'})
        quotes(self.service, self.read)
        c = self.service.data_plane_registry.connections
        c.command('owner', dict(action='update', connection_id='sina_tencent', request_id='delivery',
            expected_revision=c.get('owner','sina_tencent').revision,
            scope={'rights':{**RIGHTS,'raw_export':'allow','retain':'allow'}}))
        _, self.snap = self.call('/entities/resolve', dict(session_id='chat', query='平安'))
        self.subject = self.snap['discussion_subjects'][0]['subject_id']
        self.first = self.select('000001')

    def read(self, codes, indices):
        self.calls.append(codes)
        self.started.set()
        assert self.release.wait(5)
        return [{**exchange_metadata(c,'SZSE' if c=='000001' else 'SSE'), 'code':c,
                 'source':'sina','currency':'CNY','price':11.35 if c=='000001' else 44.56,
                 'previous_close':10,'as_of':datetime.now(timezone.utc).isoformat(),
                 'units':{'price':'CNY/share','previous_close':'CNY/share'}} for c in codes]

    def select(self, code, previous=None):
        status, result = self.call('/entities/confirm', dict(
            session_id='chat', snapshot_id=self.snap['snapshot_id'], version=self.snap['version'],
            choices={self.subject:'SEC:CN:A:'+code},source_call='select-'+code,
            **({'expected_versions':{self.subject:previous}} if previous else {})))
        self.assertEqual(status,200,result)
        return result['confirmations'][0]['confirmation_id']

    def query(self, cid, key, scope='primary', operation='quotes'):
        return self.call('/market/query', dict(session_id='chat',call_id=key,arguments={
            'operation':operation, **({'confirmation_id':cid} if cid else {})}),
            headers={'X-Huohuo-Research-Scope':scope})

    def test_directory_header_protects_all_three_chat_lookups_and_worker_threads(self):
        from huohuo.research_entities.resolution import directory
        from source_fixtures import listed_directory
        self.service.mandates.entities.directory = directory
        headers = {"X-Huohuo-Directory-Mode":"catalog"}
        with ExitStack() as stack:
            listed_directory(stack)
            with patch('requests.get') as endpoint:
                for path,body in [
                    ('/entities/search',dict(query='622202')),
                    ('/research-tools/run',dict(session_id='chat',call_id='shortened',
                                                tool_id='security_lookup',arguments={'name':'私房钱'})),
                    ('/entities/resolve',dict(session_id='chat',query='帮我核对中国铀业、影石创新的财报')),
                ]:
                    status,result = self.call(path,body,headers=headers)
                    self.assertEqual(status,200,result)
                self.assertEqual([s['primary_entity_id'] for s in result['discussion_subjects']],
                                 ['SEC:CN:A:001280','SEC:CN:A:688775'])
                endpoint.assert_not_called()
            status,normal = self.call('/entities/search',dict(query='影石创新'))
            self.assertEqual(status,200)
            self.assertEqual(normal['candidates'][0]['code'],'688775')

    def test_only_explicit_search_form_can_use_keyword_suggestions(self):
        from huohuo.research_entities.resolution import directory
        from source_fixtures import listed_directory
        self.service.mandates.entities.directory = directory
        form = {"X-Huohuo-Directory-Mode":"suggest"}
        with ExitStack() as stack:
            listed_directory(stack)
            with patch('requests.get', side_effect=AssertionError('unexpected suggestion')) as endpoint:
                for idx, (path, body, headers) in enumerate([
                    ('/entities/search',dict(query='622202'),{}),
                    ('/entities/search',dict(query='私房钱'),{"X-Huohuo-Directory-Mode":"unknown"}),
                    ('/research-tools/run',dict(session_id='chat',call_id='lookup',
                                               tool_id='security_lookup',arguments={'name':'年底买房首付'}),form),
                    ('/entities/resolve',dict(session_id='chat',query='帮我看下中国铀业、睿智医药、年底买房首付'),{}),
                    ('/entities/resolve',dict(session_id='chat',query='帮我分析中国铀业、睿智医药、借款 123456'),form),
                ]):
                    with self.subTest(index=idx):
                        status,result = self.call(path,body,headers=headers)
                        self.assertEqual(status,200,result)
                        if path=='/entities/resolve':
                            self.assertEqual([s['primary_entity_id'] for s in result['discussion_subjects'][:2]],
                                             ['SEC:CN:A:001280','SEC:CN:A:300149'])
                        endpoint.assert_not_called()
            import requests
            with patch('requests.get',wraps=requests.get) as endpoint:
                status, result = self.call('/entities/search',dict(query='影石创新'),headers=form)
                self.assertEqual(status,200)
                self.assertEqual(result['candidates'][0]['code'],'688775')
                self.assertEqual([c.kwargs['params']['q'] for c in endpoint.call_args_list],['影石创新'])

    def test_venue_restriction_precedes_fetch_and_replay(self):
        for scope in ('HKEX','restricted','SSE','BSE','invalid'):
            self.assertEqual(self.query(self.first,'restricted-'+scope,scope)[0],400)
            self.assertEqual(self.query(None,'news-'+scope,scope,'news')[0],400)
        self.assertFalse(self.calls)
        status, out = self.query(self.first,'same','SZSE')
        self.assertEqual((status,out['status']),(200,'ok'))
        self.assertEqual(self.query(self.first,'same','HKEX')[0],400)
        self.assertEqual(self.calls,[['000001']])

    def test_changed_selection_cannot_admit_or_export_an_inflight_quote(self):
        self.release.clear()
        results = []
        thread = Thread(target=lambda:results.append(self.query(self.first,'late')))
        thread.start()
        try:
            self.assertTrue(self.started.wait(3))
            second = self.select('601318',self.first)
        finally:
            self.release.set()
            thread.join(6)
        status, out = results[0]
        self.assertEqual((status,out['status'],out.get('reason')),(200,'unavailable','CONFIRMATION_CHANGED'))
        self.assertNotIn('11.35',str(out))
        db = self.service.data_plane_gateway.ledger.store._connect()
        row = db.execute("SELECT result FROM research_tool_calls WHERE call_id='late'").fetchone()
        self.assertNotIn('11.35',row[0])
        self.assertEqual(db.execute("SELECT count(*) FROM data_source_uses WHERE kind='tool'").fetchone()[0],0)
        eid = out['evidence_id']
        spec = dict(format='json',title='行情',content_kind='evidence',evidence_ids=[eid],limitations='合成样本',
            tables=[dict(name='报价',evidence_id=eid,records_path=['data','items'],
                         columns=[dict(key='price',type='number',label='报价')])])
        self.assertEqual(self.call('/deliverables/create',dict(session_id='chat',call_id='file',spec=spec))[0],400)
        self.assertEqual(self.query(self.first,'late')[0],400)
        self.assertEqual(self.query(second,'new','SSE')[1]['data']['codes'],['601318'])
