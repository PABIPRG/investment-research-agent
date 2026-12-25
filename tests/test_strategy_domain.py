"""策略全链路受控回归；行情均为显式注入的合成样本，不是市场收益。"""
import math
import tempfile
import unittest
from datetime import date, timedelta, datetime, timezone
from pathlib import Path
from unittest.mock import patch
from huohuo.execution import Repository, Conflict, Missing
from huohuo.mandates import Mandates
from huohuo.contracts import Invalid
from huohuo.strategies.service import Strategies


def bars(start='2025-01-01', count=260):
    start = date.fromisoformat(start)
    result = []
    for i in range(count):
        price = 20 + i * .015 + 4 * math.sin(i / 7)
        result.append({'date': (start + timedelta(days=i)).isoformat(),
                       'open': price, 'high': price+1, 'low': price-1,
                       'close': price+.2, 'volume': 100000+i})
    return result


class StrategyDomainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.time = datetime(2025, 10, 1, tzinfo=timezone.utc).timestamp()
        self.repo = Repository(Path(self.tmp.name)/'test.sqlite', clock=lambda:self.time)
        self.core = Mandates(self.repo, 'strategy-tests')
        self.calls = []
        def history(code, start, end):
            self.calls.append((code,start,end))
            result={'records':[x for x in bars(count=800) if start<=x['date']<=end],
                    'source':'synthetic:strategy-domain-tests', 'adjustment':'qfq'}
            if isinstance(code,dict):
                from test_security_strategy import response
                result=response(code,result['records'],adjustment='qfq')
            return result
        self.service = Strategies(self.core.store, history=history, clock=lambda:self.time)
        self.seq = 0
        from huohuo.research_entities.security_search import search,reset_cache
        reset_cache()
        for code in ('600519','000001'):
            search(code,loader=lambda:[{'code':'600519','name':'贵州茅台'},{'code':'000001','name':'平安银行'}])

    def tearDown(self):
        self.core.store.close(); self.tmp.cleanup()
    def prepare(self, action, payload, owner='alice', session='chat'):
        self.seq += 1
        return self.service.prepare(owner,session,{'request_key':f'k{self.seq}', 'action':action,'payload':payload})
    def command(self, action, payload, owner='alice'):
        p = self.prepare(action,payload,owner)
        return self.service.commit(owner,'chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
    def create(self):
        return self.command('create',{'name':'合成动量验证', 'kind':'momentum','params':{'n':5},
            'securities':[{'code':'600519','name':'贵州茅台'}],
            'rationale':'用于受控测试的合成假设，不代表投资建议', 'direction':'利好',
            'auto_apply_evolution':False})['strategy']
    def test_new_instance_unknown_returns_and_no_network(self):
        with patch('requests.Session.get',side_effect=AssertionError('no HTTP')):
            view=self.service.read('alice')
        self.assertEqual(view['strategies'],[])
        self.assertIsNone(view['attribution']['overall'])
        self.assertTrue(view['pool']['closed_loop_enabled'])
        self.assertEqual(view['preview']['preview_status'],'none')
        self.assertEqual(self.calls,[])
    def test_confirmation_is_scoped_idempotent_and_versioned(self):
        p=self.prepare('create',{'name':'测试规则','kind':'momentum','params':{'n':10},
            'securities':[{'code':'600519','name':'贵州茅台'}],'direction':'利好','rationale':'测试假设'})
        self.assertEqual(self.service.read('alice')['strategies'],[])
        for user,session in [('bob','chat'),('alice','other')]:
            with self.assertRaises(Missing):self.service.commit(user,session,{'preview_id':p['preview_id'],'request_key':p['request_key']})
        body={'preview_id':p['preview_id'],'request_key':p['request_key']}
        one=self.service.commit('alice','chat',body)
        self.assertEqual(one,self.service.commit('alice','chat',body))
        self.assertEqual(one['strategy']['status'],'candidate')
        self.assertEqual(self.service.read('bob')['strategies'],[])
        with self.assertRaises(Conflict):self.service.commit('alice','chat',{**body,'request_key':'forged'})
    def test_full_chain_persists_real_computations(self):
        s=self.create();sid=s['id']
        result=self.command('backtest',{'strategy_id':sid,'revision':s['revision'],
            'start_date':'2025-01-01','end_date':'2025-09-30'})
        s=result['strategy'];self.assertEqual(s['status'],'active')
        self.assertIn(s['verification_status'],('passed','not_passed','insufficient'))
        self.assertEqual(result['run']['status'],'completed')
        self.assertIn('out_of_sample',s['backtest'])
        self.assertTrue(s['backtest']['extended_backtest']['equity_curve']['out']['date'])
        self.assertTrue(result['run']['evidence'])
        for _ in range(6):
            self.command('shadow',{'strategy_id':sid,'revision':s['revision']})
            self.time+=86400
            s=self.service.read('alice',sid)['strategies'][0]
        view=self.service.read('alice',sid)
        self.assertEqual(view['attribution']['days_of_data'],6)
        self.assertIsNotNone(view['attribution']['overall'])
        progress=next(p for p in view['pool']['per_strategy'] if p['strategy_id']==sid)
        self.assertEqual(progress['valid_shadow_days'],6)
        self.assertEqual(progress['remaining_shadow_days'],0)
        generated=self.command('evolve',{'strategy_id':sid,'revision':s['revision']})
        self.assertIn('actions',generated['evolution'])
        self.assertFalse(generated['evolution']['applied'])
        self.assertEqual(self.service.read('alice',sid)['preview']['preview_status'],'pending' if generated['evolution']['actions'] else 'none')
        restarted=Strategies(self.core.store,history=self.service.history,clock=lambda:self.time)
        self.assertEqual(restarted.read('alice',sid)['attribution'],view['attribution']|{'as_of':restarted.read('alice',sid)['attribution']['as_of']})
    def test_failures_do_not_activate_or_fabricate_shadow(self):
        s=self.create()
        self.service.history=lambda *_:(_ for _ in ()).throw(RuntimeError('synthetic source failed'))
        p=self.prepare('backtest',{'strategy_id':s['id'],'revision':s['revision'],
            'start_date':'2025-01-01','end_date':'2025-09-30'})
        r=self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
        self.assertEqual(r['run']['status'],'failed')
        self.assertEqual(r['strategy']['status'],'candidate')
        self.assertIsNone(self.service.read('alice')['attribution']['overall'])
    def test_invalid_rules_dates_and_symbols_rejected(self):
        base={'name':'测试','kind':'ma_cross','params':{'fast':20,'slow':5},
              'securities':[{'code':'600519','name':'贵州茅台'}],'direction':'利好','rationale':'测试'}
        for bad in [base,base|{'kind':'arbitrary'},base|{'params':{'fast':5,'slow':20,'shell':'bad'}},
                    base|{'kind':'momentum','params':{'n':float('nan')}},
                    base|{'securities':[{'code':'../data','name':'bad'}]}]:
            with self.assertRaises(Invalid):self.prepare('create',bad)
        with self.assertRaisesRegex(Invalid,'breakout 不支持参数 vol_mult；可用参数：n'):
            self.prepare('create',{**base,'kind':'breakout','params':{'n':20,'vol_mult':2}})
        for changes, field in [
            ({'kind': []}, r'payload\.kind'),
            ({'params': {'slow': 200}}, r'payload\.params\.slow'),
            ({'params': {'fast': 1.5}, 'asset_pool': {}}, r'payload\.params\.fast'),
            ({'params': {}, 'asset_pool': {}}, r'payload\.asset_pool\.top_n'),
        ]:
            with self.subTest(field=field), self.assertRaisesRegex(Invalid, field):
                self.prepare('create', {**base, **changes})
        with self.assertRaises(Invalid) as invalid:
            self.prepare('create', {**base, 'params': {'sensitive' * 500: 2}})
        self.assertNotIn('sensitive', str(invalid.exception))
        s=self.create()
        for start,end in [('2025-02-30','2025-09-30'),('2024-01-01','2028-01-01')]:
            with self.assertRaises(Invalid):self.prepare('backtest',{'strategy_id':s['id'],'revision':s['revision'],'start_date':start,'end_date':end})
    def test_read_does_not_mutate_and_unknown_scope_never_falls_back(self):
        s=self.create(); db=self.core.store._connect()
        before=db.total_changes
        self.service.read('alice'); self.service.read('alice')
        self.assertEqual(before,db.total_changes)
        for sid in ['missing','../data']:
            with self.assertRaises((Invalid,Missing)):self.service.read('alice',sid)
    def test_expired_preview_cannot_write(self):
        s=self.create();p=self.prepare('retire',{'strategy_id':s['id'],'revision':s['revision']})
        self.time+=1900
        with self.assertRaises(Conflict):self.service.commit('alice','chat',{'preview_id':p['preview_id'],'request_key':p['request_key']})
        self.assertEqual(self.service.read('alice')['strategies'][0]['status'],'candidate')
    def test_delete_removes_current_strategy_runtime_and_schedule_but_keeps_audit_snapshot(self):
        from huohuo.strategies.storage import Documents
        s=self.create();sid=s['id'];db=self.core.store._connect()
        self.assertIn(sid,self.service.read('alice')['automation']['strategy_ids'])
        db.execute(
            'INSERT INTO strategy_positions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            ('alice',sid,'600519','贵州茅台','holding',100,10,'2025-09-30',11,1100,0,1100,1,
             '2025-09-30','2025-09-30',self.time),
        )
        db.execute(
            'INSERT INTO strategy_signals VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            ('SIG_delete_test','alice',sid,s['revision'],'RUN_delete','600519','贵州茅台','buy',
             '2025-09-29','2025-09-30',10,100,0,100,None,'disabled','[]',self.time),
        )
        result=self.command('delete',{'strategy_id':sid,'revision':s['revision']})
        self.assertEqual(result['run']['status'],'completed')
        self.assertEqual(result['deleted']['positions_removed'],1)
        self.assertEqual(result['deleted']['signals_removed'],1)
        view=self.service.read('alice')
        self.assertEqual(view['strategies'],[])
        self.assertNotIn(sid,view['automation']['strategy_ids'])
        self.assertEqual(view['strategy_positions'],[])
        self.assertEqual(view['strategy_signals'],[])
        archive=Documents(self.core.store,'alice').get('deleted_strategies',sid)
        self.assertEqual(archive['strategy']['name'],'合成动量验证')
        self.assertEqual(archive['positions'][0]['symbol'],'600519')
        with self.assertRaises(Missing):self.service.read('alice',sid)

if __name__=='__main__':unittest.main()
