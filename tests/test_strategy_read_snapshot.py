"""策略只读页面不等待其他连接的写锁；不访问任何外部来源。"""
import sqlite3
import threading
import unittest
import test_strategy_domain as fixtures

class StrategyReadSnapshotTests(unittest.TestCase):
    setUp = fixtures.StrategyDomainTests.setUp
    tearDown = fixtures.StrategyDomainTests.tearDown

    def test_page_read_completes_while_another_connection_holds_write_lock(self):
        self.service.read('alice')
        writer=sqlite3.connect(self.repo.path,isolation_level=None)
        done=threading.Event();result=[];errors=[]
        def read():
            try:result.append(self.service.read('alice'))
            except Exception as error:errors.append(error)
            finally:
                self.core.store.close_current_connection()
                done.set()
        writer.execute('BEGIN IMMEDIATE')
        thread=threading.Thread(target=read);thread.start()
        try:
            completed=done.wait(1)
        finally:
            writer.execute('ROLLBACK');writer.close();thread.join(6)
        self.assertTrue(completed,'只读页面被另一个连接的写锁阻塞')
        self.assertEqual(errors,[])
        self.assertEqual(result[0]['strategies'],[])
        self.assertEqual(self.calls,[])

    def test_history_is_bounded_finite_current_trajectory_and_owned(self):
        from datetime import date,timedelta
        from huohuo.strategies.storage import Documents
        docs=Documents(self.core.store,'alice')
        sid='STR_'+'a'*24
        docs.set('strategies',sid,{'id':sid,'name':'合成','status':'active','kind':'momentum','symbols':[],
            'definition_version':2,'engine_version':'current','evolve':{},'verification_status':'insufficient'})
        docs.set('shadows','meta:'+sid,{'trajectory_id':'current'})
        for i in range(70):
            day=(date(2025,1,1)+timedelta(days=i)).isoformat()
            docs.set('shadow_equity',day,{'overall_nav':1,'strategies':{
                sid:{'nav':1+i/100,'trajectory_id':'current','engine_version':'current'},
                'other':{'nav':9}}})
        for i,(nav,trajectory,engine,overall) in enumerate([(9,'old','current',1),(9,'current','old',1),(0,'current','current',0),(-1,'current','current',0),(None,'current','current',0),(2,'current','current',0)]):
            day=(date(2025,4,1)+timedelta(days=i)).isoformat()
            docs.set('shadow_equity',day,{'overall_nav':overall,'strategies':{
                sid:{'nav':nav,'trajectory_id':trajectory,'engine_version':engine}}})
        docs.set('shadow_equity','invalid-date',{'overall_nav':0,'strategies':{sid:{'nav':3,'trajectory_id':'current','engine_version':'current'}}})
        view=self.service.read('alice')
        history=view['strategy_shadow'][sid]['history']
        self.assertEqual(len(history),60)
        self.assertEqual(history[0],{'date':'2025-01-11','nav':1.1})
        self.assertEqual(history[-1]['date'],'2025-03-11')
        self.assertEqual(set(view['strategy_shadow']),{sid})
        self.assertEqual(self.service.read('bob')['strategy_shadow'],{})
        self.assertEqual(self.calls,[])
        scoped=self.service.read('alice',sid)['strategy_shadow'][sid]['history']
        self.assertEqual(scoped[-1],{'date':'2025-04-06','nav':2})
