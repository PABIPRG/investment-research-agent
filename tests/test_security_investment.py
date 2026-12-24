import copy
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from huohuo.execution import Repository, Conflict
from huohuo.contracts import Invalid
from huohuo.mandates import Mandates
from huohuo.investment.service import Investment
from huohuo.investment.collections import CollectionProvider
from huohuo.investment.valuation import account_view
from huohuo.research_entities import security_search as search
from huohuo.research_entities.security_identity import normalize

class SecurityInvestmentTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.core=Mandates(Repository(Path(self.tmp.name)/'db.sqlite'),'phase3')
        self.inv=Investment(self.core.store)
        self.addCleanup(self.core.store.close);self.addCleanup(self.tmp.cleanup)
        self.addCleanup(search.reset_cache);search.reset_cache()
    def candidate(self, code='513180', **changes):
        raw={'code':code,'name':'合成ETF','kind':'fund','exchange':'SSE' if code.startswith(('5','6')) else 'SZSE','fund_structure':'etf','fund_type':'指数型-海外股票','exposure_scope':'cross_border'}
        raw.update(changes)
        row=normalize([raw])[0]
        row.update(expires_at=4102444800,usable_for_confirmation=True,source_evidence=[{'provider':'fixture','fetched_at':1000}])
        search._name_records[('fixture',row['kind'],row['entity_id'],row['exchange'],code)]=copy.deepcopy(row)
        return row
    def payload(self, row):
        return {'ticker':row['code'],'name':'手填名称不能改类型','quantity':100,'cost_price':1,'effective_at':'2026-01-01T00:00:00+08:00','reason':'合成期初',
                'security':{k:row[k] for k in ('entity_id','instrument_key','identity_version')}}
    def save(self, command, payload):
        p=self.inv.preview('owner',{'command':command,'payload':payload})
        return self.inv.commit('owner',{'preview_id':p['preview_id'],'request_key':p['preview_id']})
    def test_full_identity_persisted_shared_by_holdings_watchlist_trade_and_collection(self):
        for code in ('513180','510300','159915','600519'):
            row=self.candidate(code,**({'kind':'stock'} if code=='600519' else {}))
            self.save('holding',self.payload(row))
            self.save('watchlist',{'ticker':code,'name':row['name'],'reason':'合成','remove':False,'security':self.payload(row)['security']})
            self.save('trade',{'request_id':'trade-'+code,'ticker':code,'side':'buy','quantity':10,'price':2,'fees':0,'traded_at':'2026-02-01T00:00:00+08:00','affects_holdings':True,'security':self.payload(row)['security']})
            facts=self.inv.read('owner')
            for key in ('holdings','watchlist','trades'):
                record=next(x for x in facts[key] if x['ticker']==code)
                self.assertEqual(record['instrument_key'],row['instrument_key'])
                self.assertEqual(record['entity_id'],row['entity_id'])
                self.assertEqual(record['identity_status'],'verified')
            self.assertIn(row['entity_id'],[x['entity_id'] for x in CollectionProvider(self.inv,'owner').read_snapshot('holdings')['members']])
        self.assertEqual(self.inv.read('owner')['holdings'][0]['quantity'],110)
        search.reset_cache()
        self.assertEqual(self.inv.read('owner')['holdings'][0]['identity_status'],'verified')
        self.assertEqual(self.inv.snapshot('owner',1)['holdings'][0]['instrument_key'],'SSE:513180')
    def test_source_attributes_cannot_override_manual_facts(self):
        row=self.candidate(attributes={'quantity':999,'cost_price':999,'ticker':'600519','name':'来源不应覆盖用户名称'})
        facts=self.save('holding',self.payload(row))['facts']
        record=facts['holdings'][0]
        self.assertEqual(record['ticker'],'513180')
        self.assertEqual(record['quantity'],100)
        self.assertEqual(record['cost_price'],1)
        self.assertEqual(record['name'],'手填名称不能改类型')

    def test_bad_reference_index_and_version_rejected(self):
        row=self.candidate()
        for changes in ({'entity_id':'INDEX:HSTECH'},{'instrument_key':'SZSE:513180'},{'identity_version':'tampered'}):
            body=self.payload(row);body['security'].update(changes)
            with self.assertRaises((Invalid,Conflict)):self.inv.preview('owner',{'command':'holding','payload':body})
        search.reset_cache()
        with self.assertRaises((Invalid,Conflict)):self.inv.preview('owner',{'command':'holding','payload':self.payload(row)})
    def test_frozen_preview_survives_cache_loss_and_revision_preserves_binding(self):
        row=self.candidate();p=self.inv.preview('owner',{'command':'holding','payload':self.payload(row)})
        search.reset_cache()
        self.inv.inspect_preview('owner',p['preview_id'])
        self.inv.commit('owner',{'preview_id':p['preview_id'],'request_key':p['preview_id']})
        self.save('holding',self.payload(row))
        self.save('trade',{'request_id':'bound-trade','ticker':row['code'],'side':'buy','quantity':10,'price':2,'traded_at':'2026-02-01T00:00:00+08:00','affects_holdings':True})
        self.save('revision',{'revision_id':'bound-revision','trade_request_id':'bound-trade','operation':'void','affects_holdings':True,'reason':'重复'})
        self.assertEqual(self.inv.read('owner')['holdings'][0]['instrument_key'],'SSE:513180')
        self.assertEqual(self.inv.read('owner')['holdings'][0]['quantity'],100)
    def test_unverified_legacy_read_does_not_claim_stock_and_no_fact_write(self):
        row=self.candidate('600519',kind='stock');body=self.payload(row);body.pop('security');search.reset_cache()
        self.save('holding',body)
        version=self.inv.read('owner')['version']
        self.assertEqual(self.inv.read('owner')['holdings'][0]['identity_status'],'format_valid')
        self.assertEqual(self.inv.read('owner')['holdings'][0]['asset_type'],'unknown')
        self.assertEqual(self.inv.read('owner')['version'],version)

class StrictValuationTests(unittest.TestCase):
    def test_exchange_quote_gate_and_partial_coverage(self):
        from test_account_valuation import NOW, Market, facts, position
        stock=position();etf={**position('513180'),'asset_type':'fund','instrument_key':'SSE:513180','currency':'CNY','quantity_unit':'份','identity_status':'verified'}
        valid={'code':'513180','instrument_key':'SSE:513180','price':2,'previous_close':1.9,'units':{'price':'CNY/share','previous_close':'CNY/share'},'price_type':'exchange_last','adjustment':'none','currency':'CNY','as_of':NOW.isoformat(),'observed_at':NOW.isoformat(),'source':'fixture'}
        for changes in ({'price_type':'fund_nav'},{'price_type':'iopv'},{'currency':'HKD'},{'instrument_key':'SZSE:513180'},{'adjustment':'qfq'},{'price_type':None}):
            v=account_view(facts([etf]),Market([{**valid,**changes}]),now=NOW)
            self.assertIsNone(v['market_value']['value'],changes)
        v=account_view(facts([etf,stock]),Market([valid]),now=NOW)
        self.assertIsNone(v['market_value']['value'])
        self.assertEqual(v['coverage']['status'],'partial')
        self.assertEqual(v['covered_market_value']['value'],200)
        self.assertEqual(v['sources'][0]['price_type'],'exchange_last')
        self.assertEqual(v['sources'][0]['currency'],'CNY')
