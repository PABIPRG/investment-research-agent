"""Phase four: synthetic identities/data only; public acceptance is recorded separately."""
import unittest
from unittest.mock import patch
from datetime import datetime, timezone
from huohuo.contracts import Invalid
from huohuo.execution import Conflict
from huohuo.strategies import validation
from huohuo.research_entities.security_identity import normalize
from huohuo.strategies.history import collect
from huohuo.research_entities.toolbox.context import ToolUnavailable


def instrument(code='513180', exchange='SSE', **attrs):
    return normalize([{'code':code,'name':'合成ETF','kind':'fund','exchange':exchange,
        'fund_structure':'etf','fund_type':'指数型-海外股票','attributes':attrs}])[0] | {'source_evidence':[{'provider':'synthetic'}]}

class Identity(unittest.TestCase):
    def test_etf_requires_source_binding_and_versions(self):
        s=instrument(); ref={k:s[k] for k in ('entity_id','instrument_key','identity_version')}
        p={'name':'合成策略','kind':'momentum','params':{'n':5},'direction':'利好','rationale':'合成测试',
           'securities':[{'code':'513180','name':'用户名称','security':ref}]}
        with patch('huohuo.research_entities.security_search.cached_name',return_value=s):
            d=validation.definition(p)
        self.assertEqual(d['definition_version'],2)
        self.assertEqual(d['securities'][0]['instrument_key'],'SSE:513180')
        self.assertEqual(d['rule_semantics_version'],'six-rules-v1')
        with self.assertRaises(Invalid):validation.definition(p|{'securities':[{'code':'513180','name':'ETF'}]})
        for attrs in [{'underlying_asset_class':'unknown'},{'fund_structure':'lof'},{'underlying_asset_class':'bond'}]:
            wrong=instrument(**attrs)
            with patch('huohuo.research_entities.security_search.cached_name',return_value=wrong),self.assertRaises((Invalid,Conflict)):
                validation.definition(p)


def response(item, rows, **extra):
    return {'records':rows,'source':'synthetic:exchange','provider':'synthetic','endpoint':'fixture',
            'source_symbol':item['instrument_key'],'instrument_key':item['instrument_key'],
            'price_type':'exchange_ohlcv','frequency':'daily','currency':'CNY','timezone':'Asia/Shanghai',
            'calendar':item['identifiers']['exchange'],'adjustment':'none','normalization_version':'synthetic-v1',
            'data_mode':'controlled','volume_unit':'份','volume_verified':True,'volume_unit_evidence':'fixture contract',**extra}

class HistoryQuality(unittest.TestCase):
    def setUp(self):
        self.s=instrument();self.clock=lambda:datetime(2026,12,1,4,tzinfo=timezone.utc).timestamp()
        self.rows=[{'date':'2026-11-27','open':2,'close':2,'high':3,'low':1,'volume':10},
                   {'date':'2026-11-30','open':2,'close':2,'high':3,'low':1,'volume':0}]
    def get(self,r,**opts):return collect(lambda *_:r,self.s,'2026-08-01','2026-12-01',self.clock,**opts)
    def test_rejects_wrong_type_currency_market_adjustment_and_metadata(self):
        for edit in [{'price_type':'fund_nav'},{'currency':'HKD'},{'instrument_key':'SZSE:513180'},
                     {'adjustment':'unknown'},{'provider':None}]:
            with self.subTest(edit=edit),self.assertRaises(ToolUnavailable):self.get(response(self.s,self.rows,**edit))
    def test_strict_order_window_intraday_conflicting_duplicate_and_ohlcv(self):
        for rows in [self.rows[::-1],self.rows+[self.rows[-1]|{'close':2.1}],
                     [self.rows[0]|{'date':'2026-07-31'}],[self.rows[0]|{'date':'2026-12-01'}],
                     [self.rows[0]|{'low':2.5}],[self.rows[0]|{'open':0}],
                     [self.rows[0]|{'volume':None}],self.rows*600,[]]:
            with self.subTest(rows=rows[:2]),self.assertRaises(ToolUnavailable):self.get(response(self.s,rows))
    def test_missing_sessions_not_filled_or_called_complete(self):
        rows,ev=self.get(response(self.s,self.rows,expected_sessions=['2026-11-27','2026-11-30','2026-11-26']))
        self.assertEqual(len(rows),2);self.assertEqual(ev['gaps']['missing_sessions'],['2026-11-26'])
        self.assertEqual(ev['gaps']['status'],'partial');self.assertEqual(ev['complete_through'],'2026-11-30')
    def test_volume_unknown_rejected_and_zero_is_valid(self):
        with self.assertRaises(ToolUnavailable):self.get(response(self.s,self.rows,volume_unit='unknown'),requires_volume=True)
        rows,ev=self.get(response(self.s,self.rows),requires_volume=True)
        self.assertEqual(rows[1]['volume'],0);self.assertIn('sha256',ev)

class RuleSemantics(unittest.TestCase):
    def frame(self,values,**extra):
        import pandas as pd
        return pd.DataFrame([{'date':str(i),'open':v,'close':v,'high':v,'low':v,'volume':10,**extra} for i,v in enumerate(values)])
    def test_ma_momentum_equal_and_warmup(self):
        from huohuo.strategies.legacy import strategies as c
        df=self.frame([1,1,1,2,2,2])
        self.assertEqual(c.signal_series(df,'ma_cross',{'fast':2,'slow':3}).tolist(),[0,0,0,1,1,0])
        self.assertEqual(c.signal_series(df,'momentum',{'n':2}).tolist(),[0,0,0,1,1,0])
    def test_rsi_middle_is_flat_not_hold(self):
        import pandas as pd
        from huohuo.strategies.legacy import strategies_01 as c
        with patch.object(c,'_rsi',return_value=pd.Series([10,50,70,80,20])):
            self.assertEqual(c.signal_series(self.frame([1]*5),'rsi_reversal',{'n':2,'oversold':30,'overbought':70}).tolist(),[1,0,0,0,1])
        self.assertEqual(c.signal_series(self.frame([1,2,3]),'rsi_reversal',{'n':2}).tolist(),[0,0,0])
    def test_channel_shift_equal_and_hold(self):
        from huohuo.strategies.legacy import strategies as c
        df=self.frame([2,3,4,4,3,1])
        self.assertEqual(c.signal_series(df,'breakout',{'n':2}).tolist(),[0,0,1,1,0,0])
        df['volume']=[10,10,20,0,0,0]
        self.assertEqual(c.signal_series(df,'volume_breakout',{'n':2,'vol_mult':1.5}).tolist(),[0,0,1,1,0,0])
        df['volume']=0
        self.assertEqual(c.signal_series(df,'volume_breakout',{'n':2,'vol_mult':1.5}).tolist(),[0]*6)
    def test_bollinger_ddof1_and_equal_mean_hold(self):
        from huohuo.strategies.legacy import strategies as c
        df=self.frame([10,10,10,10,5,8,10])
        self.assertEqual(c.signal_series(df,'bollinger',{'n':5,'k':1.9}).iloc[4],0)
        self.assertEqual(c.signal_series(df,'bollinger',{'n':5,'k':1}).tolist(),[0,0,0,0,1,1,0])
    def test_all_rules_causal(self):
        from huohuo.strategies.legacy import strategies as c
        import math
        df=self.frame([20+3*math.sin(i/4) for i in range(160)])
        for kind,rule in validation.RULES.items():
            p={k:v[0] for k,v in rule.items()}
            self.assertEqual(c.signal_series(df,kind,p)[:90].tolist(),c.signal_series(df.iloc[:90],kind,p).tolist())

class CostReplay(unittest.TestCase):
    def test_next_open_last_close_and_no_double_fee(self):
        import pandas as pd
        from huohuo.strategies.legacy.strategies_02 import costed_replay
        f=pd.DataFrame([{'date':'a','open':10,'close':100},{'date':'b','open':20,'close':30},{'date':'c','open':40,'close':50}])
        z={'commission_bps':0,'slippage_bps':0,'sell_tax_bps':0}
        gross=costed_replay(f,pd.Series([1,0,0]),100,z)
        self.assertEqual(gross['equity'],[100,150,200])
        net=costed_replay(f,pd.Series([1,0,0]),100,z|{'commission_bps':10,'sell_tax_bps':5})
        expected=100/1.001*2*(1-.0015)
        self.assertAlmostEqual(net['equity'][-1],expected)
        self.assertAlmostEqual(sum(t['fee'] for t in net['ledger']),net['fees'])
        forced=costed_replay(f,pd.Series([1,1,1]),100,z)
        self.assertEqual(forced['ledger'][-1]['price'],50)
    def test_cost_inputs_finite_explicit(self):
        from huohuo.strategies.calculations import cost_assumption
        for v in [{}, {'commission_bps':float('nan'),'slippage_bps':0,'sell_tax_bps':0}]:
            with self.assertRaises(Invalid):cost_assumption(v)

import test_strategy_domain as fixtures
class StrategyLifecycle(unittest.TestCase):
    setUp=fixtures.StrategyDomainTests.setUp
    tearDown=fixtures.StrategyDomainTests.tearDown
    prepare=fixtures.StrategyDomainTests.prepare
    command=fixtures.StrategyDomainTests.command
    def candidate(self, kind='momentum'):
        s=instrument();self.s=s
        p={'name':'合成ETF策略','paper_trade':False,'signal_notifications':False,'evolution_notifications':False,'auto_apply_evolution':False,'kind':kind,'params':{},'direction':'利好','rationale':'合成测试',
           'securities':[{'code':'513180','name':'用户名称','security':{k:s[k] for k in ('entity_id','instrument_key','identity_version')}}]}
        self.provider_patch=patch('huohuo.research_entities.security_search.cached_name',return_value=s)
        self.provider_patch.start();self.addCleanup(self.provider_patch.stop)
        return p
    def test_full_identity_fair_costs_receipt_persistence_and_failure(self):
        p=self.candidate();s=self.command('create',p)['strategy']
        result=self.command('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})
        self.assertEqual(result['run']['status'],'completed',result['run'].get('error'))
        report=result['backtest'];self.assertEqual(report['data_mode'],['controlled'])
        self.assertEqual([r['single_side_bps'] for r in report['cost_sensitivity']],[0,5,10])
        for part in ('in','out'):
            self.assertEqual(report['gross'][part]['curve']['date'],report['buy_and_hold']['net'][part]['curve']['date'])
            self.assertLessEqual(report['net'][part]['curve']['nav'][-1],report['gross'][part]['curve']['nav'][-1])
            self.assertAlmostEqual(report['net'][part]['fees'],sum(x['fee'] for x in report['net'][part]['per_symbol']['513180']['ledger']))
        restarted=type(self.service)(self.core.store,history=self.service.history,clock=lambda:self.time)
        self.assertEqual(restarted.read('alice',s['id'])['strategies'][0]['backtest'],result['strategy']['backtest'])
        self.service.history=lambda *_:response(self.s,[],price_type='fund_nav')
        r=self.command('backtest',{'strategy_id':s['id'],'revision':result['strategy']['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})
        self.assertEqual(r['run']['status'],'failed');self.assertEqual(r['strategy']['backtest'],result['strategy']['backtest'])
    def test_identity_change_between_preview_and_commit_conflicts(self):
        p=self.prepare('create',self.candidate())
        with patch('huohuo.research_entities.security_search.cached_name',return_value=self.s|{'identity_version':'changed'}),self.assertRaises(Conflict):
            self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
        self.assertEqual(self.service.read('alice')['strategies'],[])
    def test_legacy_result_read_unchanged_and_legacy_engine_retained(self):
        from huohuo.strategies.storage import Documents
        docs=Documents(self.core.store,'alice')
        old={'id':'STR_old','name':'旧策略','kind':'momentum','params':{'n':5},'symbols':['600519'],
             'securities':[{'code':'600519','name':'旧名称'}],'direction':'利好','revision':1,'status':'candidate',
             'verification_status':'insufficient','backtest':{'original':'preserved'}}
        with self.core.store.transaction():docs.set('strategies',old['id'],old)
        self.assertEqual(self.service.read('alice',old['id'])['strategies'][0],old)
        r=self.command('backtest',{'strategy_id':old['id'],'revision':1,'start_date':'2025-01-01','end_date':'2025-09-30'})
        self.assertEqual(r['run']['status'],'completed');self.assertEqual(r['backtest']['definition_version'],1)
    def test_actual_backtest_rejects_unknown_volume_and_under40(self):
        s=self.command('create',self.candidate('volume_breakout'))['strategy']
        self.service.history=lambda item,a,b:response(item,fixtures.bars(count=80),volume_verified=False)
        r=self.command('backtest',{'strategy_id':s['id'],'revision':1,'start_date':'2025-01-01','end_date':'2025-09-30'})
        self.assertEqual(r['run']['status'],'failed');self.assertIn('单位',r['run']['error'])

class SavedStrategyPurpose(unittest.TestCase):
 def test_saved_strategy_revalidated_without_cache_but_new_create_cannot_use_snapshot(self):
  s=instrument();saved={k:s[k] for k in ('entity_id','instrument_key','identity_version','identifiers','attributes','source_evidence','code','name')}
  with patch('huohuo.research_entities.security_search.cached_name',return_value=None):
   validation.check_identities([saved],allow_saved=True)
   with self.assertRaises(Invalid):validation.check_identities([saved])
  with patch('huohuo.research_entities.security_search.cached_name',return_value=s|{'identity_version':'changed'}),self.assertRaises(Conflict):
   validation.check_identities([saved],allow_saved=True)
