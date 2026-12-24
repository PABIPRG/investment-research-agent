import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from huohuo.execution import Repository, Conflict
from huohuo.mandates import Mandates
from huohuo.contracts import Invalid
from huohuo.research_entities.confirmation import EntityConfirmation
from huohuo.research_entities.tool_bridge import ResearchToolBridge
from huohuo.research_entities.tool_contracts import catalog, validate_args
from huohuo.research_entities.registry.tools import TOOL_REGISTRY
from huohuo.research_entities.toolbox.registry import HANDLERS, validate_toolbox
from huohuo.research_entities.toolbox.contracts import ToolResult
from huohuo.research_entities.toolbox.context import ToolUnavailable

class ResearchToolTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.now=1000
  self.repo=Repository(Path(self.tmp.name)/'db.sqlite',clock=lambda:self.now)
  self.core=Mandates(self.repo,'test')
  self.entities=EntityConfirmation(self.repo,directory=lambda:{'status':'ok','rows':[{'code':'600519','name':'贵州茅台'}],'source':{'provider':'fixture'}})
  self.bridge=ResearchToolBridge(self.repo,self.entities)
 def tearDown(self):
  self.core.store.close();self.tmp.cleanup()
 def confirm(self, eid='SEC:CN:A:600519', principal='alice'):
  snap=self.entities.resolve(principal,'chat','贵州茅台'+('股票' if eid.startswith('SEC:') else '公司'))
  return self.entities.confirm(principal,'chat',snap['snapshot_id'],snap['version'],{snap['mentions'][0]['mention_id']:eid},'native')['confirmations'][0]['confirmation_id']
 def test_catalog_complete_and_registry_semantics(self):
  entries=catalog();self.assertEqual(len(entries),68);self.assertEqual({x['name'] for x in entries},set(HANDLERS));self.assertEqual(validate_toolbox(),[])
  for entry in entries:
   self.assertEqual(entry['availability'],TOOL_REGISTRY[entry['name']].availability)
   self.assertNotIn('authorized',entry['parameters']['properties'])
   self.assertNotIn('session_id',entry['parameters']['properties'])
  macro=next(x for x in entries if x['name']=='macro_series_lookup')
  self.assertNotIn('confirmation_id',macro['parameters']['properties'])
  self.assertEqual(macro['parameters']['required'],['name'])
  validate_args('macro_series_lookup',{'name':'CPI','limit':12})
  with self.assertRaises(Invalid):validate_args('macro_series_lookup',{'limit':12})
 def test_validation_rejects_identity_override_and_bad_types(self):
  for args in [{'confirmation_id':'x','code':'000001'},{'confirmation_id':'x','limit':True},{'confirmation_id':'x','days':0},{'confirmation_id':'x','start_date':'2026-02-30'},{'confirmation_id':'x','authorized':True}]:
   with self.assertRaises(Invalid):validate_args('quote_history',args)
 def test_live_local_handler_and_durable_result(self):
  snap=self.entities.resolve('alice','chat','人形机器人');m=snap['mentions'][0]
  cid=self.entities.confirm('alice','chat',snap['snapshot_id'],snap['version'],{m['mention_id']:m['candidates'][0]['entity_id']},'native')['confirmations'][0]['confirmation_id']
  r=self.bridge.run('alice','chat','c1','theme_lookup',{'confirmation_id':cid})
  self.assertEqual(r['status'],'ok');self.assertIn('人形机器人',str(r['data']))
  self.assertEqual(ResearchToolBridge(self.repo,self.entities).evidence('alice','chat',r['evidence_id']),r)
  with self.assertRaises(Invalid):self.bridge.evidence('alice','other',r['evidence_id'])
 def test_confirmed_binding_replay_and_expiry(self):
  cid=self.confirm();seen=[]
  def handler(call):
   seen.append(call.entities[0].entity_id)
   self.assertEqual(call.entities[0].identifiers.get('exchange'),'SSE')
   return ToolResult(tool_id=call.tool_id,status='ok',data={'records':[{'value':1}]},source='fixture')
  with patch.dict(HANDLERS,{'quote_history':handler}):
   result=self.bridge.run('alice','chat','c1','quote_history',{'confirmation_id':cid})
   self.assertEqual(self.bridge.run('alice','chat','c1','quote_history',{'confirmation_id':cid}),result)
   self.assertEqual(seen,['SEC:CN:A:600519'])
   with self.assertRaises(Conflict):self.bridge.run('alice','chat','c1','quote_history',{'confirmation_id':cid,'limit':1})
   for user,session in [('bob','chat'),('alice','other')]:
    with self.assertRaises(Invalid):self.bridge.run(user,session,'c2','quote_history',{'confirmation_id':cid})
   self.now+=3601
   with self.assertRaises(Invalid):self.bridge.run('alice','chat','c2','quote_history',{'confirmation_id':cid})
   with self.assertRaises(Invalid):self.bridge.run('alice','chat','c1','quote_history',{'confirmation_id':cid})
 def test_monitor_does_not_run_without_program_authorization(self):
  def forbidden(_):raise AssertionError('must not execute')
  with patch.dict(HANDLERS,{'event_monitor_setup':forbidden}):
   self.assertEqual(self.bridge.run('alice','chat','c','event_monitor_setup',{})['status'],'needs_authorization')
 def test_failure_is_evidence_not_empty_data(self):
  cid=self.confirm()
  def failure(_):raise ToolUnavailable('fixture source unavailable')
  with patch.dict(HANDLERS,{'quote_history':failure}):
   r=self.bridge.run('alice','chat','c','quote_history',{'confirmation_id':cid})
  self.assertEqual(r['status'],'unavailable');self.assertEqual(self.bridge.evidence('alice','chat',r['evidence_id']),r)
 def test_company_cannot_be_used_as_stock(self):
  cid=self.confirm('CO:CN:A:600519')
  with self.assertRaisesRegex(Invalid,'需要A股股票；当前确认的是上市公司'):
   self.bridge.run('alice','chat','c','quote_history',{'confirmation_id':cid})
 def test_legacy_service_is_not_probed(self):
  self.assertEqual(self.bridge.run('alice','chat','c','strategy_pool_lookup',{})['status'],'unavailable')

 def test_security_discovery_reuses_public_directory_without_confirmation(self):
  with patch('huohuo.research_entities.tool_bridge.search_securities',return_value={'status':'ok','candidates':[{'code':'600519','name':'贵州茅台'}],'source':{'provider':'fixture'}}):
   result=self.bridge.run('alice','chat','discover','security_lookup',{'code':'600519'})
  self.assertEqual(result['status'],'ok')
  self.assertEqual(self.entities.current('alice','chat'),[])
  with patch('huohuo.research_entities.tool_bridge.search_securities',return_value={'status':'unavailable','source':{'provider':'fixture'}}):
   self.assertEqual(self.bridge.run('alice','chat','failure','security_lookup',{'code':'600519'})['status'],'unavailable')

 def test_independent_research_calls_never_share_price_cache(self):
  from huohuo.research_entities.toolbox.cache import NON_CACHEABLE_TOOLS
  self.assertIn('company_relationship_lookup',NON_CACHEABLE_TOOLS)
  self.assertIn('industry_chain_lookup',NON_CACHEABLE_TOOLS)
  cid_alice=self.confirm(principal='alice')
  cid_bob=self.confirm(principal='bob')
  calls=[]
  def handler(call):
   calls.append(call.request.request_id)
   return ToolResult(tool_id=call.tool_id,status='ok',data={'records':[{'n':len(calls)}]},source='fixture')
  with patch.dict(HANDLERS,{'quote_history':handler}):
   r1=self.bridge.run('alice','chat','cache-1','quote_history',{'confirmation_id':cid_alice})
   r2=self.bridge.run('alice','chat','cache-2','quote_history',{'confirmation_id':cid_alice})
   self.assertEqual(len(calls),2)
   self.assertFalse(r1.get('cache_hit'))
   self.assertFalse(r2.get('cache_hit'))
   # Different principal must not share cache entries.
   r_bob=self.bridge.run('bob','chat','cache-3','quote_history',{'confirmation_id':cid_bob})
   self.assertEqual(len(calls),3)
   self.assertFalse(r_bob.get('cache_hit'))
   # Advance clock past quote_history 300s TTL.
   self.now+=301
   r3=self.bridge.run('alice','chat','cache-4','quote_history',{'confirmation_id':cid_alice})
   self.assertEqual(len(calls),4)
   self.assertFalse(r3.get('cache_hit'))

 def test_convertible_bond_fallback_and_benchmark_lookup(self):
  import pandas as pd
  from huohuo.research_entities.adapters.storage_memory import InMemoryEntityRepository
  from huohuo.research_entities.toolbox.context import ToolContext
  from huohuo.research_entities.toolbox.executor import ToolExecutor
  from huohuo.research_entities.toolbox.cache import TTLCache
  def fail_info(**_kw):
   raise RuntimeError('info down')
  def ok_cov(**_kw):
   return pd.DataFrame([{'债券代码':'113050','债券简称':'南银转债'}])
  ctx_ok=ToolContext(InMemoryEntityRepository(),akshare_module=SimpleNamespace(bond_zh_cov_info=fail_info,bond_zh_cov=ok_cov))
  ex_ok=ToolExecutor(ctx_ok,audit=False,persist_evidence=False,cache=TTLCache())
  res=ex_ok.execute_tool('convertible_bond_lookup',params={'code':'113050'})
  self.assertEqual(res.status,'ok')
  self.assertEqual(res.source,'akshare.bond_zh_cov')
  def fail_cov(**_kw):
   raise RuntimeError('cov down')
  ctx_down=ToolContext(InMemoryEntityRepository(),akshare_module=SimpleNamespace(bond_zh_cov_info=fail_info,bond_zh_cov=fail_cov))
  ex_down=ToolExecutor(ctx_down,audit=False,persist_evidence=False,cache=TTLCache())
  res_down=ex_down.execute_tool('convertible_bond_lookup',params={'code':'113050'})
  self.assertEqual(res_down.status,'unavailable')
  # Benchmark lookup & performance lookup should no longer fail with ModuleNotFoundError.
  for code,expected_bench,expected_cs in [('600519','sh.000300','000300'),('300750','sz.399006','399006'),('688981','sh.000688','000688'),('830799','bj.899050','899050')]:
   b=ex_ok.execute_tool('benchmark_lookup',params={'code':code})
   self.assertEqual(b.status,'ok')
   self.assertEqual(b.data['records'][0]['benchmark_code'],expected_bench)
   self.assertEqual(b.data['records'][0]['csindex_code'],expected_cs)
  def ok_index_daily(symbol):
   return pd.DataFrame([{'date':'2026-12-01','close':3900.0},{'date':'2026-12-02','close':3950.0}])
  ctx_perf=ToolContext(InMemoryEntityRepository(),akshare_module=SimpleNamespace(stock_zh_index_daily=ok_index_daily))
  ex_perf=ToolExecutor(ctx_perf,audit=False,persist_evidence=False,cache=TTLCache())
  perf=ex_perf.execute_tool('benchmark_performance_lookup',params={'code':'600519'})
  self.assertEqual(perf.status,'ok')
  self.assertEqual(perf.data['benchmark_code'],'sh.000300')

 def test_call_akshare_does_not_leak_no_proxy(self):
  from huohuo.market.process import utf8_process_env
  from huohuo.research_entities.adapters.storage_memory import InMemoryEntityRepository
  from huohuo.research_entities.toolbox.context import ToolContext
  seen_inside=[]
  def ping():
   seen_inside.append(os.environ.get('NO_PROXY',''))
   return 'pong'
  clean_env={k:v for k,v in os.environ.items() if k not in ('NO_PROXY','no_proxy')}
  with patch.dict(os.environ,clean_env,clear=True):
   ctx=ToolContext(InMemoryEntityRepository(),akshare_module=SimpleNamespace(ping=ping))
   self.assertEqual(ctx.call_akshare('ping'),'pong')
   self.assertNotIn('*',os.environ.get('NO_PROXY',''))
   self.assertNotIn('*',utf8_process_env().get('NO_PROXY',''))
   with patch('huohuo.research_entities.toolbox.context.os.name','nt'):
    self.assertEqual(ctx.call_akshare('ping'),'pong')
    self.assertIn('*',seen_inside[-1])
    self.assertNotIn('NO_PROXY',os.environ)
    self.assertNotIn('no_proxy',os.environ)
    self.assertNotIn('NO_PROXY',utf8_process_env())
