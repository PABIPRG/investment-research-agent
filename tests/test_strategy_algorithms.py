"""迁入算法的非对称日期、因果时序、预案与事务边界回归。"""
import unittest
from unittest.mock import patch
import test_strategy_domain as fixtures
bars=fixtures.bars
from huohuo.strategies.legacy import strategies,evolution
from huohuo.strategies.legacy.runtime import runtime
from huohuo.strategies.storage import Documents
from huohuo.execution import Conflict

class Algorithms(unittest.TestCase):
 def test_dates_are_aligned_without_future_backfill(self):
  import pandas as pd
  a=pd.DataFrame([{'date':'2025-01-01','open':10,'close':10},{'date':'2025-01-03','open':10,'close':20}])
  b=pd.DataFrame([{'date':'2025-01-02','open':10,'close':10},{'date':'2025-01-03','open':10,'close':10}])
  curve=strategies.portfolio_equity_curve({'a':(a,pd.Series([1,1])),'b':(b,pd.Series([0,0]))},100)
  self.assertEqual(curve['date'],['2025-01-01','2025-01-02','2025-01-03'])
  self.assertEqual(curve['nav'],[1,1,1.5])
 def test_all_six_rules_are_causal_and_next_bar_execution(self):
  df=strategies._make_df(bars(count=200))
  from huohuo.strategies.validation import RULES
  for kind,cfg in RULES.items():
   params={k:v[0] for k,v in cfg.items()}
   full=strategies.signal_series(df,kind,params)
   prefix=strategies.signal_series(df.iloc[:100].copy(),kind,params)
   self.assertEqual(full.iloc[:100].tolist(),prefix.tolist())
  import pandas as pd
  tiny=pd.DataFrame([{'date':'2025-01-01','open':10,'close':20},{'date':'2025-01-02','open':30,'close':30},{'date':'2025-01-03','open':40,'close':40}])
  trades=strategies.simulate_trades(tiny,pd.Series([1,0,0]))
  self.assertEqual(trades[0]['entry_price'],30)
  self.assertEqual(trades[0]['exit_price'],40)
 def test_shadow_replay_exposes_idempotent_fill_transactions(self):
  import pandas as pd
  from huohuo.strategies.legacy import shadow
  frame=pd.DataFrame([
   {'date':'2025-01-01','open':10,'close':10},
   {'date':'2025-01-02','open':20,'close':20},
   {'date':'2025-01-03','open':30,'close':30},
   {'date':'2025-01-04','open':40,'close':40},
  ])
  state=shadow._replay_pos(frame,pd.Series([1,1,0,0]),100, '600519')
  self.assertEqual([x['side'] for x in state['transactions']],['buy','sell'])
  self.assertEqual([x['signal_date'] for x in state['transactions']],['2025-01-01','2025-01-03'])
  self.assertEqual([x['trade_date'] for x in state['transactions']],['2025-01-02','2025-01-04'])
  self.assertEqual(state['transactions'][0]['price'],20)
  self.assertEqual(state['transactions'][1]['price'],40)

class EvolutionBoundaries(unittest.TestCase):
 setUp=fixtures.StrategyDomainTests.setUp
 tearDown=fixtures.StrategyDomainTests.tearDown
 prepare=fixtures.StrategyDomainTests.prepare
 command=fixtures.StrategyDomainTests.command
 create=fixtures.StrategyDomainTests.create
 # Reuse fixture helpers; inherit the full chain for the same storage/clock wiring.
 def seed_positive_shadow(self):
  s=self.create();docs=Documents(self.core.store,'alice')
  with self.core.store.transaction():
   s={**s,'status':'active','verification_status':'passed','backtest':{'thresholds_pass':True}}
   docs.set('shadows','meta:'+s['id'],{'trajectory_id':'controlled-v2'})
   docs.set('strategies',s['id'],s)
   for i,nav in enumerate([1,1.01,1.02,1.03,1.05]):
    docs.set('shadow_equity',f'2025-09-{20+i:02}',{'overall_nav':nav,'strategies':{s['id']:{'nav':nav,'initial_capital':100000,'equity':nav*100000,'trajectory_id':'controlled-v2','engine_version':'strategy-date-aligned-v2'}}})
  return s,docs
 def test_confirmed_apply_creates_child_and_rejects_stale_evidence(self):
  s,docs=self.seed_positive_shadow();generated=self.command('evolve',{'strategy_id':s['id'],'revision':s['revision']})
  preview=generated['evolution'];self.assertTrue(preview['actions'])
  self.assertEqual(docs.get('strategies',s['id'])['evolve']['tier'],1)
  p=self.prepare('apply',{'strategy_id':s['id'],'revision':s['revision'],'preview_token':preview['preview_token']})
  applied=self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
  self.assertEqual(applied['run']['status'],'completed')
  self.assertEqual(docs.get('strategies',s['id'])['evolve']['tier'],2)
  children=[x for x in docs.all('strategies').values() if x.get('mutated_from')==s['id']]
  self.assertTrue(children)
  self.assertTrue(all(x['status']=='candidate' and x['revision']==1 for x in children))
  self.assertTrue(all(x['securities'][0]['name']=='贵州茅台' for x in children))
  child=children[0]
  result=self.command('backtest',{'strategy_id':child['id'],'revision':child['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})
  self.assertEqual(result['run']['status'],'completed')
 def test_apply_is_atomic_if_later_action_fails(self):
  s,docs=self.seed_positive_shadow();generated=self.command('evolve',{'strategy_id':s['id'],'revision':s['revision']})
  p=self.prepare('apply',{'strategy_id':s['id'],'revision':s['revision'],'preview_token':generated['evolution']['preview_token']})
  original=docs.all('strategies');real=evolution._apply_action;seen=[]
  def fail_second(store,action):
   seen.append(action)
   if len(seen)==2:raise RuntimeError('injected action failure')
   return real(store,action)
  # Facade reexport isn't the call site's symbol; patch the actual migrated function.
  from huohuo.strategies.legacy import evolution_05
  with patch.object(evolution_05,'_apply_action',side_effect=fail_second):
   r=self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
  self.assertEqual(r['run']['status'],'failed')
  self.assertEqual(docs.all('strategies'),original)
  self.assertEqual(self.service.read('alice',s['id'])['preview']['preview_status'],'pending')
 def test_live_version_changes_reject_old_confirmation(self):
  s,docs=self.seed_positive_shadow();p=self.prepare('retire',{'strategy_id':s['id'],'revision':s['revision']})
  with self.core.store.transaction():docs.set('shadows','new-evidence',{'source':'controlled'})
  with self.assertRaises(Conflict):self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
 def test_cancel_during_collection_prevents_late_writes(self):
  s=self.create();provider=self.service.history
  def cancel(*args):
   run=next(r for r in self.service.read('alice')['runs'] if r['status']=='running')
   self.service.cancel('alice',{'run_id':run['id']})
   return provider(*args)
  self.service.history=cancel
  result=self.command('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})
  self.assertEqual(result['run']['status'],'cancelled')
  self.assertEqual(result['strategy']['status'],'candidate')
 def test_pool_scope_recombination_is_reachable(self):
  s,docs=self.seed_positive_shadow()
  second=self.command('create',{'name':'第二项合成亲本','kind':'ma_cross','params':{'fast':5,'slow':20},
      'securities':[{'code':'000001','name':'平安银行'}],'direction':'利好','rationale':'受控重组回归'})['strategy']
  with self.core.store.transaction():
   docs.set('shadows','meta:'+second['id'],{'trajectory_id':'controlled-v2'})
   docs.set('strategies',second['id'],{**second,'status':'active','verification_status':'passed','backtest':{'thresholds_pass':True}})
   for i,nav in enumerate([1,1.02,1.04,1.06,1.08]):
    key=f'2025-09-{20+i:02}';row=docs.get('shadow_equity',key)
    row['strategies'][second['id']]={'nav':nav,'initial_capital':100000,'equity':nav*100000,'trajectory_id':'controlled-v2','engine_version':'strategy-date-aligned-v2'}
    row['overall_nav']=(row['strategies'][s['id']]['nav']+nav)/2
    docs.set('shadow_equity',key,row)
  version=self.service.read('alice')['state_version']
  generated=self.command('evolve',{'scope':'pool','state_version':version})
  self.assertEqual(generated['run']['status'],'completed')
  actions=generated['evolution']['actions']
  self.assertEqual(len([a for a in actions if a['type']=='promote']),2)
  self.assertTrue(any(a.get('parent_b') for a in actions))
  self.assertEqual(docs.get('strategies',s['id'])['evolve']['tier'],1)
  # Clearing a warning on an already promoted strategy is not a second parent.
  with self.core.store.transaction():
   docs.set('strategies',s['id'],{**s,'evolve':{'tier':2,'state':'watch'}})
  version=self.service.read('alice')['state_version']
  preview=self.command('evolve',{'scope':'pool','state_version':version})['evolution']
  actions=preview['actions']
  self.assertTrue(any(a.get('sid')==s['id'] and a.get('from')=='watch' and a.get('to')=='active' for a in actions))
  self.assertFalse(any(a.get('parent_b') or a.get('parent')==s['id'] for a in actions))
  self.assertEqual(docs.get('strategies',s['id'])['evolve']['state'],'watch')
 def test_first_promotion_lifts_warning_and_still_allows_eligible_children(self):
  from huohuo.strategies.evolution_records import read_evolution_page
  s,docs=self.seed_positive_shadow()
  sid=s['id']
  with self.core.store.transaction():
   docs.set('strategies',sid,{**s,'evolve':{'state':'watch','tier':1}})
  payload={'strategy_id':sid,'revision':s['revision']}
  preview=self.command('evolve',payload)['evolution']
  self.assertTrue(preview['actions'][0]['clears_warning'])
  query={'strategy_id':sid,'evolution_page':1}
  self.assertEqual(read_evolution_page(self.service,'alice',query)['total'],0)
  self.assertTrue(any(a.get('parent')==sid for a in preview['actions']))
  confirmation=self.prepare('apply',{**payload,'preview_token':preview['preview_token']})
  self.assertIn('升级并解除风险警示',confirmation['summary'])
  self.service.commit('alice','chat',{'preview_id':confirmation['preview_id'],'request_key':confirmation['request_key']})
  current=docs.get('strategies',sid)
  self.assertEqual((current['status'],current['evolve']['state'],current['evolve']['tier']),('active','active',2))
  self.assertTrue(all(r['status']=='candidate' for key,r in docs.all('strategies').items() if key!=sid))
  page=read_evolution_page(self.service,'alice',query)
  self.assertEqual((page['total'],page['changed_total']),(1,1))
  entry=page['events'][0]
  self.assertFalse(entry['automatic'])
  self.assertTrue(entry['actions'][0]['clears_warning'])
  children=[a['sid'] for a in entry['actions'] if a['type']=='mutate']
  self.assertEqual(set(children),set(docs.all('strategies'))-{sid})
  for child in children:
   self.assertEqual(read_evolution_page(self.service,'alice',{**query,'strategy_id':child})['total'],0)
 def test_warning_clears_only_after_an_eligible_confirmed_assessment(self):
  s,docs=self.seed_positive_shadow()
  sid=s['id']
  payload={'strategy_id':sid,'revision':s['revision']}
  warned={**s,'evolve':{'state':'watch','tier':2}}
  with self.core.store.transaction():
   docs.set('strategies',sid,{**warned,'backtest':{'extended_backtest':{'per_symbol':{
    '600519':{'in_winrate_pct':85,'out_winrate_pct':30,'out_trades':8}}}}})
  self.assertEqual(self.command('evolve',payload)['evolution']['actions'],[])
  with self.core.store.transaction():docs.set('strategies',sid,warned)
  preview=self.command('evolve',payload)['evolution']
  self.assertEqual(preview['preview_status'],'pending')
  self.assertEqual(len(preview['actions']),1)
  self.assertEqual(docs.get('strategies',sid)['evolve']['state'],'watch')
  confirm=self.prepare('apply',{**payload,'preview_token':preview['preview_token']})
  self.assertIn('解除风险警示',confirm['summary'])
  self.assertNotIn('升级',confirm['summary'])
  with self.core.store.transaction():docs.set('shadows','changed',{'evidence':True})
  with self.assertRaises(Conflict):
   self.service.commit('alice','chat',{'preview_id':confirm['preview_id'],'request_key':confirm['request_key']})
  self.assertEqual(docs.get('strategies',sid)['evolve']['state'],'watch')
  fresh=self.command('evolve',payload)['evolution']
  self.command('apply',{**payload,'preview_token':fresh['preview_token']})
  self.assertEqual(docs.get('strategies',sid)['evolve']['state'],'active')
  self.assertEqual(len(docs.all('strategies')),1)
 def test_source_evidence_binding_and_prior_insufficient_not_counted(self):
  from huohuo.contracts import Invalid
  body={'name':'来源验证','kind':'momentum','params':{'n':10},'securities':[{'code':'600519','name':'贵州茅台'}],
      'direction':'利好','rationale':'测试','source_evidence_ids':['not-owned']}
  with self.assertRaises(Invalid):self.prepare('create',body)
  s=self.create();docs=Documents(self.core.store,'alice')
  self.assertTrue(docs.all('events_ledger'))
  from huohuo.strategies.legacy import priors
  self.assertIsNone(priors.oos_passed({'verification_status':'insufficient','backtest':{'out_of_sample':{'win_rate_pct':100}}}))
 def test_stale_regime_not_used_when_today_index_fails(self):
  s=self.create();r=self.command('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'});s=r['strategy']
  docs=Documents(self.core.store,'alice')
  with self.core.store.transaction():
   changed={**s,'gene':{**s['gene'],'regime_gate':{'allow':['trend_up'],'miss_mode':'on_default'}}}
   docs.set('strategies',s['id'],changed)
   docs.set('market_regime','2025-09-29',{'date':'2025-09-29','regime':'trend_down'})
   docs.set('market_regime','_latest','2025-09-29')
  provider=self.service.history
  class IndexFailure:
   def __call__(self,*args):return provider(*args)
   def index(self,*args):raise RuntimeError('synthetic index failure')
  self.service.history=IndexFailure()
  result=self.command('shadow',{'strategy_id':s['id'],'revision':s['revision']})
  self.assertEqual(result['run']['status'],'completed')
  from huohuo.strategies import market
  self.assertEqual(market.latest(docs,s,self.service.today().isoformat())['regime'],'unknown')
  self.assertEqual(docs.get('market_regime','_latest'),'2025-09-29')
 def test_hibernation_is_skipped_and_retains_index_evidence(self):
  s=self.create();s=self.command('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})['strategy']
  docs=Documents(self.core.store,'alice')
  with self.core.store.transaction():
   docs.set('strategies',s['id'],{**s,'gene':{**s['gene'],'regime_gate':{'allow':['trend_down'],'miss_mode':'on_default'}}})
  provider=self.service.history
  class IndexSuccess:
   def __call__(self,*args):return provider(*args)
   def index(self,start,end):
    rows=provider('000300',start,end)
    # Explicit steadily rising synthetic OHLCV gives trend_up.
    rows['records']=[{**b,'open':100+i,'close':100+i,'high':101+i,'low':99+i} for i,b in enumerate(rows['records'])]
    return rows
  self.service.history=IndexSuccess()
  result=self.command('shadow',{'strategy_id':s['id'],'revision':s['revision']})
  self.assertEqual(result['run']['status'],'skipped')
  self.assertFalse(docs.all('shadow_equity'))
  self.assertTrue(result['run']['evidence'])
  self.assertTrue(docs.all('market_index'))
 def test_pool_cannot_bypass_each_strategy_minimum_days(self):
  s,docs=self.seed_positive_shadow()
  b=self.command('create',{'name':'仅两日的合成策略','kind':'momentum','params':{'n':6},
      'securities':[{'code':'000001','name':'平安银行'}],'direction':'利好','rationale':'验证样本不足门槛'})['strategy']
  with self.core.store.transaction():
   docs.set('shadows','meta:'+b['id'],{'trajectory_id':'controlled-v2'})
   docs.set('strategies',b['id'],{**b,'status':'active','verification_status':'passed','backtest':{'thresholds_pass':True}})
   for key,nav in [('2025-09-23',1.04),('2025-09-24',1.08)]:
    row=docs.get('shadow_equity',key);row['strategies'][b['id']]={'nav':nav,'initial_capital':100000,'equity':nav*100000,'trajectory_id':'controlled-v2','engine_version':'strategy-date-aligned-v2'};docs.set('shadow_equity',key,row)
  version=self.service.read('alice')['state_version']
  generated=self.command('evolve',{'scope':'pool','state_version':version})
  self.assertEqual(generated['run']['status'],'completed')
  self.assertFalse(any(a.get('sid')==b['id'] or a.get('parent')==b['id'] or a.get('parent_b')==b['id'] for a in generated['evolution']['actions']))
  item=next(p for p in generated['evolution']['per_strategy'] if p['strategy_id']==b['id'])
  self.assertIn('已模拟跟踪 2 个交易日',item['reason'])
  single=self.command('evolve',{'strategy_id':b['id'],'revision':b['revision']})
  self.assertEqual(single['evolution']['status'],'waiting_data')
 def test_insufficient_oos_cannot_generate_mutation_or_be_parent(self):
  s,docs=self.seed_positive_shadow()
  with self.core.store.transaction():docs.set('strategies',s['id'],{**docs.get('strategies',s['id']),'verification_status':'insufficient','backtest':{'thresholds_pass':False,'out_of_sample':{'win_rate_pct':100}}})
  r=self.command('evolve',{'strategy_id':s['id'],'revision':s['revision']})
  self.assertEqual(r['run']['status'],'completed')
  self.assertFalse(any(a['type']=='mutate' for a in r['evolution']['actions']))
 def test_unknown_rule_rejected_explicitly(self):
  import pandas as pd
  from huohuo.strategies.legacy import evolution_02
  df=pd.DataFrame([{'date':'2025-01-01','open':10,'high':11,'low':9,'close':10,'volume':100}])
  with self.assertRaises(ValueError):
   strategies.signal_series(df,'unknown_kind',{})
  with self.assertRaises(ValueError):
   evolution_02._mutate_params('unknown_kind',{},0)
 def test_v2_backtest_populates_per_symbol_and_enables_overfit_check(self):
  from huohuo.strategies.legacy import fitness
  s=self.create()
  r=self.command('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':'2025-01-01','end_date':'2025-09-30'})
  self.assertEqual(r['run']['status'],'completed')
  extended=r['backtest']['extended_backtest']
  per=extended.get('per_symbol')
  self.assertIsInstance(per,dict)
  self.assertIn('600519',per)
  for key in ('in_winrate_pct','in_trades','in_cum_ret_pct','out_winrate_pct','out_trades','out_cum_ret_pct','oos_ok'):
   self.assertIn(key,per['600519'])
  ov=fitness.overfit_of(extended,gap_pct=25.0,min_trades=1)
  self.assertNotEqual(ov['basis'],'not_run')
