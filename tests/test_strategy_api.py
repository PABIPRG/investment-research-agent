"""真实 loopback HTTP 与侧车工具桥；不访问任何外部数据源。"""
import json,tempfile,threading,unittest
from pathlib import Path
from urllib.request import Request,build_opener,ProxyHandler
from urllib.error import HTTPError
from huohuo.server import Service

class StrategyApi(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory()
  self.server=Service({'host':'127.0.0.1','port':0,'database':str(Path(self.tmp.name)/'api.sqlite'),
      'principal':'alice','instance_id':'strategy-api-tests','user_token':'test-user','worker_token':'test-worker'})
  self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
  self.client=build_opener(ProxyHandler({}))
  from huohuo.research_entities.security_search import search,reset_cache
  reset_cache()
  for code in ('600519','000001'):
      search(code,loader=lambda:[{'code':'600519','name':'贵州茅台'},{'code':'000001','name':'平安银行'}])

 def tearDown(self):
  self.server.shutdown();self.server.server_close();self.thread.join();self.server.mandates.store.close();self.tmp.cleanup()
 def call(self,path,body=None,token='test-user',attempt=None):
  req=Request(f'http://127.0.0.1:{self.server.server_port}'+path,
      data=None if body is None else json.dumps(body).encode(),headers={'Authorization':'Bearer '+token,'Content-Type':'application/json',**({'X-Attempt-Token':attempt} if attempt else {})})
  try:
   with self.client.open(req,timeout=3) as r:return r.status,json.load(r)
  except HTTPError as e:
   with e:return e.code,json.load(e)
 def test_duplicate_port_cannot_interrupt_existing_strategy_runs(self):
  from unittest.mock import patch
  from huohuo.strategies.service import Strategies
  config={**self.server.config,'port':self.server.server_port}
  with patch.object(Strategies,'recovery') as recover:
   with self.assertRaises(OSError):Service(config)
   recover.assert_not_called()
 def test_auth_and_no_browser_identity_override(self):
  self.assertEqual(self.call('/strategies',token='wrong')[0],403)
  self.assertEqual(self.call('/strategies/query',{'principal':'bob'})[0],400)
  status,data=self.call('/strategies');self.assertEqual(status,200)
  self.assertEqual(data['strategies'],[]);self.assertIsNone(data['attribution']['overall'])
 def test_evolution_pages_are_scoped_and_count_changes_after_receipt_deduplication(self):
  from huohuo.strategies.storage import Documents
  store=self.server.mandates.store
  sid='STR_'+'a'*24
  def query(**kwargs):
   return self.call('/strategies/query',{'strategy_id':sid,'evolution_page':1,**kwargs})
  with store.transaction():
   Documents(store,'alice').set('strategies',sid,{'id':sid,'status':'active','revision':1})
   db=store._connect()
   def add(i,action='evolve',status='completed',token=None,actions=None,applied=False,owner='alice',target=sid):
    result={'evolution':{'preview_token':token,'actions':actions or [],'applied':applied}}
    if applied and action=='evolve':result['evolution_auto_apply']={'applied':True}
    db.execute('INSERT INTO strategy_runs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      (str(i),owner,target,str(i),action,status,i,i,'v1',json.dumps(result),None,None))
    db.execute('INSERT INTO strategy_run_subjects VALUES(?,?,?)',(str(i),owner,target))
   warning={'sid':sid,'type':'demote','from':'active','to':'watch','fitness':{'nav':.94},
            'reason':'模拟净值 0.9400 ≤ 警示线 0.95，暂停推荐，继续模拟跟踪'}
   add(1,token='one',actions=[warning])
   add(2,'apply',token='one',actions=[warning],applied=True)
   add(3,'apply','failed',token='one',actions=[warning])
   for i in range(4,100):add(i)
   add(100,token='two',actions=[{'type':'promote','sid':sid,'from':'watch','to':'active'}],applied=True)
   add(101,token='pool',actions=[{'sid':'other','type':'retire','name':'不相关数据'}],applied=True)
   add(102,owner='bob')
   add(103,target='other')
   add(104,'shadow')
  code,first=query()
  self.assertEqual(code,200)
  self.assertEqual((first['total'],first['changed_total'],first['page_size']),(100,2,3))
  self.assertEqual([e['id'] for e in first['events']],['101','100','99'])
  self.assertEqual(first['events'][0]['actions'],[])
  self.assertNotIn('不相关数据',str(first))
  self.assertTrue(first['events'][1]['automatic'])
  self.assertEqual([e['id'] for e in query(evolution_page=34)[1]['events']],['2'])
  self.assertEqual(query(evolution_page=33)[1]['events'][-1]['status'],'failed')
  changes=query(changes_only=True)[1]
  self.assertEqual([e['id'] for e in changes['events']],['100','2'])
  self.assertEqual(changes['events'][1]['actions'][0]['nav'],.94)
  self.assertNotIn('推荐',str(changes))
  self.assertNotIn('preview_token',str(changes))
  for invalid in [{'evolution_page':0},{'evolution_page':True},{'changes_only':1},
                  {'principal':'bob'},{'request_key':'one'},{'strategy_id':None}]:
   self.assertEqual(query(**invalid)[0],400)
  self.assertEqual(self.call('/strategies/query',{'changes_only':True})[0],400)
  self.assertEqual(query(strategy_id='other')[0],404)
 def test_historical_warning_text_is_readable_without_writing_to_the_original_record(self):
  from huohuo.strategies.storage import Documents
  from huohuo.strategies.confirmation import action_summary
  from huohuo.strategies.evolution_records import present_evolution
  docs=Documents(self.server.mandates.store,'alice')
  sid='STR_'+'b'*24
  old='影子净值 0.9400 ≤ 观察线 0.95，降级为观察（停止推荐、继续跑影子）'
  with self.server.mandates.store.transaction():
   docs.set('strategies',sid,{'id':sid,'name':'历史策略','evolve':{'state':'watch','note':old}})
  action={'type':'demote','sid':sid,'reason':old}
  self.assertNotIn('推荐',action_summary(docs,[action]))
  view=present_evolution({'strategies':[docs.get('strategies',sid)],'runs':[],'legacy_archive':{},
                          'previews':{sid:{'actions':[action]}},'preview':{}})
  self.assertNotIn('推荐',str(view))
  self.assertNotIn('观察',str(view))
  self.assertIn('风险警示',str(view))
  self.assertEqual(docs.get('strategies',sid)['evolve']['note'],old)
 def test_three_real_research_tools_share_local_owner_state(self):
  create={'session_id':'chat','request_key':'create-one','action':'create','payload':{
      'name':'接口测试候选','kind':'momentum','params':{'n':10},'direction':'利好',
      'securities':[{'code':'600519','name':'贵州茅台'}],'rationale':'明确合成接口测试'}}
  _,p=self.call('/strategies/prepare',create)
  self.assertEqual(self.call('/strategies')[1]['strategies'],[])
  code,result=self.call('/strategies/commit',{'session_id':'chat','preview_id':p['preview_id'],'request_key':'create-one'})
  self.assertEqual(code,200);self.assertEqual(result['run']['status'],'completed')
  for name in ['strategy_pool_lookup','strategy_attribution_lookup','strategy_evolution_preview']:
   code,value=self.call('/research-tools/run',{'session_id':'chat','call_id':name,'tool_id':name,'arguments':{}})
   self.assertEqual(code,200);self.assertIn(value['status'],('ok','empty'))
   self.assertEqual(value['source'],'huohuo-sidecar:strategy')
   self.assertTrue(value['evidence_id'])
  self.assertEqual(self.call('/strategies')[1]['pool']['counts']['candidate'],1)
  self.assertEqual(self.call('/strategies/query',{'request_key':'create-one'})[1]['runs'][0]['request_key'],'create-one')
