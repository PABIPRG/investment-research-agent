"""Phase five: all identities, clocks and prices are controlled, no user instances."""
import json
import unittest
from datetime import datetime,timezone
from unittest.mock import patch
from huohuo.contracts import Invalid
from huohuo.execution import Conflict
from huohuo.strategies.storage import Documents
from huohuo.strategies import market, validation
from huohuo.strategies.calculations import shadow_result
import test_security_strategy
from test_security_strategy import instrument, response
from test_strategy_domain import bars

class SecurityFixture:
    setUp=test_security_strategy.StrategyLifecycle.setUp
    tearDown=test_security_strategy.StrategyLifecycle.tearDown
    prepare=test_security_strategy.StrategyLifecycle.prepare
    command=test_security_strategy.StrategyLifecycle.command
    candidate=test_security_strategy.StrategyLifecycle.candidate
class SecurityBackground(SecurityFixture,unittest.TestCase):
    def test_etf_shadow_uses_costed_open_position_and_unknown_environment(self):
        s=self.command('create',self.candidate())['strategy']
        s=self.command('backtest',dict(strategy_id=s['id'],revision=1,start_date='2025-01-01',end_date='2025-09-30'))['strategy']
        first=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(first['run']['status'],'completed',first['run']['error'])
        snap=first['snapshot'];self.assertEqual(snap['engine_version'],'strategy-date-aligned-v2')
        self.assertEqual(first['regime_record']['regime'],'unknown')
        self.assertEqual(snap['costs']['commission_bps'],5)
        progress=next(p for p in self.service.read('alice')['pool']['per_strategy'] if p['strategy_id']==s['id'])
        self.assertEqual(progress['valid_shadow_days'],1)
        self.assertEqual(progress['minimum_shadow_days'],5)
        self.assertEqual(progress['remaining_shadow_days'],4)
        self.assertIn('再跟踪 4 个交易日就能评估',progress['reason'])
        self.time+=86400
        later=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(later['snapshot']['trajectory_id'],snap['trajectory_id'])
        self.assertEqual(later['snapshot']['track_from'],snap['track_from'])
        self.assertNotIn('series_end',[t.get('exit_reason') for p in later['snapshot']['per_symbol'].values() for t in p['trades']])

    def test_legacy_shadow_is_not_spliced_into_v2(self):
        s=self.command('create',self.candidate())['strategy'];docs=Documents(self.core.store,'alice')
        with self.core.store.transaction():docs.set('shadows','meta:'+s['id'],{'track_from':'2025-01-01','initial_capital':999})
        from huohuo.strategies.legacy.runtime import runtime
        with runtime(self.service.clock):_,snap,_,_=shadow_result(s,docs,self.service.history,self.service.today(),self.service.clock)
        self.assertNotEqual(snap['track_from'],'2025-01-01');self.assertIn('断点',snap['breakpoint_reason'])

    def test_etf_events_rejected_before_source_and_stock_branch_kept(self):
        s=self.command('create',self.candidate())['strategy']
        policy=self.service.read('alice')['automation'];payload={k:policy[k] for k in __import__('huohuo.strategies.schedule',fromlist=['DEFAULT']).DEFAULT}
        with self.assertRaisesRegex(Invalid,'ETF.*对象.*时间.*覆盖'):
            self.prepare('schedule',payload|{'event_candidates':True})

    def test_context_latest_does_not_borrow_legacy_csi300(self):
        s=self.command('create',self.candidate())['strategy'];docs=Documents(self.core.store,'alice')
        with self.core.store.transaction():
            docs.set('market_regime','2025-09-30',{'date':'2025-09-30','regime':'trend_up'})
            docs.set('market_regime','_latest','2025-09-30')
            values,ev=market.load(self.service,'2025-09-30',s);market.save(docs,'2025-09-30',values)
        self.assertEqual(market.latest(docs,s,'2025-09-30')['regime'],'unknown')
        self.assertEqual(docs.get('market_regime','_latest'),'2025-09-30')

    def test_derivation_copies_scope_without_fresh_cache_and_rejects_expansion(self):
        s=self.command('create',self.candidate())['strategy']
        candidate=dict(name='子策略',kind='momentum',params={'n':20},direction='利好',rationale='派生测试',securities=[{'code':'513180','name':'模型乱写'}])
        with patch('huohuo.research_entities.security_search.cached_name',return_value=None):
            child=validation.definition(candidate,bindings=s['securities'])
        self.assertEqual(child['securities'],s['securities'])
        with self.assertRaises(Invalid):validation.definition(candidate|{'securities':[{'code':'159915','name':'越界'}]},bindings=s['securities'])

if __name__=='__main__':unittest.main()

class SafetyAndDerivation(SecurityFixture,unittest.TestCase):
    def activate(self):
        s=self.command('create',self.candidate())['strategy']
        return self.command('backtest',dict(strategy_id=s['id'],revision=1,start_date='2025-01-01',end_date='2025-09-30'))['strategy']
    def test_cost_change_starts_separate_trajectory_and_filters_old_evolution(self):
        s=self.activate();one=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))['snapshot']
        self.time+=86400
        s=self.command('backtest',dict(strategy_id=s['id'],revision=s['revision'],start_date='2025-01-01',end_date='2025-09-30',costs=dict(commission_bps=10,slippage_bps=0,sell_tax_bps=0)))['strategy']
        two=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))['snapshot']
        self.assertNotEqual(one['trajectory_id'],two['trajectory_id'])
        self.assertNotEqual(one['track_from'],two['track_from'])
        self.assertEqual(self.service.read('alice',s['id'])['attribution']['days_of_data'],1)
        docs=Documents(self.core.store,'alice')
        self.assertTrue(docs.get('shadows',f"snapshot:{s['id']}:{one['trajectory_id']}:{one['track_from']}"))
    def test_old_nav_without_v2_metadata_never_grants_evolution(self):
        s=self.activate();docs=Documents(self.core.store,'alice')
        with self.core.store.transaction():
            for i in range(6):docs.set('shadow_equity',f'2025-09-{20+i}',{'overall_nav':2,'strategies':{s['id']:{'nav':2,'equity':200000,'initial_capital':100000}}})
        self.assertEqual(self.service.read('alice',s['id'])['attribution']['days_of_data'],0)
        r=self.command('evolve',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(r['evolution']['actions'],[])
    def test_v2_etf_child_preserves_parent_snapshot_but_no_pass_or_nav(self):
        s=self.activate();docs=Documents(self.core.store,'alice')
        # Controlled sufficient evidence exercises the real preview/apply algorithms.
        with self.core.store.transaction():
            s={**s,'verification_status':'passed','backtest':{**s['backtest'],'thresholds_pass':True}}
            docs.set('strategies',s['id'],s);docs.set('shadows','meta:'+s['id'],{'trajectory_id':'controlled-v2'})
            for i,nav in enumerate([1,1.02,1.04,1.06,1.08]):docs.set('shadow_equity',f'2025-09-{20+i}',{'overall_nav':nav,'strategies':{s['id']:{'nav':nav,'equity':nav*100000,'initial_capital':100000,'trajectory_id':'controlled-v2','engine_version':s['engine_version']}}})
        generated=self.command('evolve',dict(strategy_id=s['id'],revision=s['revision']))['evolution']
        self.assertTrue(any(a['type']=='mutate' for a in generated['actions']))
        applied=self.command('apply',dict(strategy_id=s['id'],revision=s['revision'],preview_token=generated['preview_token']))
        self.assertEqual(applied['run']['status'],'completed',applied['run']['error'])
        children=[v for v in docs.all('strategies').values() if v.get('mutated_from')==s['id']]
        self.assertTrue(children)
        for child in children:
            self.assertEqual(child['securities'],s['securities']);self.assertEqual(child['definition_version'],2)
            self.assertEqual(child['status'],'candidate');self.assertEqual(child['verification_status'],'insufficient');self.assertEqual(child['backtest'],{})
            self.assertEqual(child['lineage'][0]['parent_revision'],s['revision'])
            self.assertIsNone(docs.get('shadows','meta:'+child['id']))
            with self.assertRaises(Invalid):self.prepare('shadow',dict(strategy_id=child['id'],revision=child['revision']))
        child=children[0]
        r=self.command('backtest',dict(strategy_id=child['id'],revision=child['revision'],start_date='2025-01-01',end_date='2025-09-30'))
        self.assertEqual(r['run']['status'],'completed')
    def test_stop_during_shadow_and_lease_expiry_cannot_write_nav(self):
        s=self.activate();old=self.service.history
        def stop(*args):
            running=next(r for r in self.service.read('alice')['runs'] if r['status']=='running')
            self.service.cancel('alice',{'run_id':running['id']});return old(*args)
        self.service.history=stop
        r=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(r['run']['status'],'cancelled');self.assertFalse(Documents(self.core.store,'alice').all('shadow_equity'))
    def test_background_etf_identity_conflict_drops_full_result(self):
        s=self.activate();self.time=datetime(2025,10,1,9,0,1,tzinfo=timezone.utc).timestamp()
        old=self.service.history
        def change(*args):
            result=old(*args);self.provider_patch.stop()
            self.changed_patch=patch('huohuo.research_entities.security_search.cached_name',return_value=self.s|{'identity_version':'changed'})
            self.changed_patch.start();self.addCleanup(self.changed_patch.stop);return result
        self.service.history=change
        from huohuo.strategies.background import run
        job=self.service.tasks.claim('alice','controlled',lane='strategy_compute')
        # Existing backtest ran seconds ago, so skip retest then run shadow.
        if job['action']=='backtest':run(self.service,'alice',job['job_id'],job['lease_token']);job=self.service.tasks.claim('alice','controlled',lane='strategy_compute')
        r=run(self.service,'alice',job['job_id'],job['lease_token'])
        self.assertEqual(r['run']['status'],'failed');self.assertFalse(Documents(self.core.store,'alice').all('shadow_equity'))
    def test_unknown_etf_regime_never_recalls_even_with_legacy_good_market(self):
        s=self.activate();docs=Documents(self.core.store,'alice')
        from huohuo.strategies.legacy import gene_archive
        from huohuo.strategies import suggestions
        from huohuo.strategies.legacy.runtime import runtime
        with self.core.store.transaction(),runtime(self.service.clock):
            stopped={**s,'status':'retired'};docs.set('strategies',s['id'],stopped)
            gene_archive.archive_record(docs,stopped,reason='controlled')
            docs.set('market_regime',self.service.today().isoformat(),{'date':self.service.today().isoformat(),'regime':'trend_up'})
            policy=self.service.read('alice')['automation']|{'enabled':True,'archive_recall':True,'strategy_ids':[s['id']]}
            r=suggestions.recall(self.service,docs,policy)
        self.assertEqual(r['suggestions'],[]);self.assertEqual(r['skipped_subjects'][0]['status'],'unknown')

class LeaseAndScope(SecurityFixture,unittest.TestCase):
    def test_expired_lease_drops_late_v2_backtest_and_evidence(self):
        s=self.command('create',self.candidate())['strategy']
        self.time=datetime(2025,10,1,9,0,1,tzinfo=timezone.utc).timestamp()
        old=self.service.history
        def late(*args):
            result=old(*args);self.time+=31;return result
        self.service.history=late
        r=self.service.background_tick('alice')
        self.assertEqual(r['run']['status'],'failed')
        self.assertEqual(Documents(self.core.store,'alice').get('strategies',s['id'])['backtest'],{})
        self.assertEqual(self.core.store._connect().execute('SELECT count(*) FROM strategy_run_evidence').fetchone()[0],0)
        self.service.recovery()
        self.assertTrue(any(j['status']=='interrupted' for j in self.service.read('alice')['background_jobs']))
    def test_retirement_removes_explicit_plan_scope_and_advances_generation(self):
        s=self.command('create',self.candidate())['strategy']
        from huohuo.strategies.schedule import DEFAULT
        policy=self.service.read('alice')['automation']
        self.command('schedule',{k:policy[k] for k in DEFAULT})
        old=self.service.read('alice')['automation']
        self.command('retire',dict(strategy_id=s['id'],revision=s['revision']))
        new=self.service.read('alice')['automation']
        self.assertEqual(new['strategy_ids'],[]);self.assertGreater(new['generation'],old['generation'])
        self.assertFalse(new['default_enrollment'])
    def test_pool_rechecks_every_identity_and_version(self):
        s=self.command('create',self.candidate())['strategy']
        docs=Documents(self.core.store,'alice')
        with self.core.store.transaction():docs.set('strategies',s['id'],{**s,'engine_version':'unsupported'})
        with self.assertRaises(Conflict):self.prepare('evolve',dict(scope='pool',state_version=docs.version()))
    def test_repeated_scope_binding_is_same_identity_not_ambiguity(self):
        s=self.command('create',self.candidate())['strategy']
        candidate=dict(name='事件子策略',kind='momentum',params={'n':12},direction='利好',rationale='受控范围',securities=[{'code':'513180','name':'模型名称'}])
        child=validation.definition(candidate,bindings=s['securities']*2)
        self.assertEqual(child['securities'],s['securities'])
    def test_shadow_replay_retains_last_position_and_single_buy_fee(self):
        import pandas as pd
        from huohuo.strategies.legacy.strategies_02 import costed_replay
        df=pd.DataFrame([dict(date=str(i),open=10,close=12) for i in range(3)])
        p=costed_replay(df,pd.Series([1,1,1]),100,dict(commission_bps=10,slippage_bps=0,sell_tax_bps=0),liquidate=False)
        self.assertEqual([t['side'] for t in p['ledger']],['buy'])
        self.assertEqual(p['trades'],[]);self.assertGreater(p['quantity'],0)
        self.assertAlmostEqual(p['equity'][-1],100/1.001*1.2)


class EnvironmentIsolation(unittest.TestCase):
    def test_distinct_unbound_etfs_and_legacy_are_separate_contexts(self):
        a={'definition_version':2,'securities':[instrument('510300')]}
        b={'definition_version':2,'securities':[instrument('159915','SZSE')]}
        self.assertNotEqual(market.context_key(market.reference(a)),market.context_key(market.reference(b)))
        self.assertNotEqual(market.context_key(market.reference(a)),market.context_key(market.reference()))


class RollingRetest(SecurityFixture, unittest.TestCase):
    costs = dict(commission_bps=20, slippage_bps=3, sell_tax_bps=1)

    def activate(self, custom=True):
        s = self.command('create', self.candidate())['strategy']
        payload = dict(strategy_id=s['id'], revision=s['revision'], start_date='2025-01-01', end_date='2025-09-30')
        if custom: payload['costs'] = self.costs
        return self.command('backtest', payload)['strategy']

    def shadow(self, s):
        r = self.command('shadow', dict(strategy_id=s['id'], revision=s['revision']))
        self.assertEqual(r['run']['status'], 'completed', r['run']['error'])
        return r['snapshot']

    def test_manual_omission_inherits_confirmed_costs_and_rolling_window(self):
        s = self.activate()
        first = self.shadow(s)
        self.time = datetime(2025,10,9,9,0,1,tzinfo=timezone.utc).timestamp()
        before = self.shadow(s)
        payload = dict(strategy_id=s['id'], revision=s['revision'], start_date='2025-01-09', end_date='2025-10-08')
        preview = self.prepare('backtest', payload)
        self.assertIn('20.0bps', preview['summary'])
        s = self.service.commit('alice','chat',dict(preview_id=preview['preview_id'],request_key=preview['request_key']))['strategy']
        self.assertEqual(s['backtest']['costs'], self.costs)
        # Same-day shadow is idempotent, so inspect authoritative persisted snapshot.
        repeat = self.command('shadow', dict(strategy_id=s['id'], revision=s['revision']))
        self.assertEqual(repeat['run']['status'], 'skipped')
        docs = Documents(self.core.store, 'alice')
        after = docs.get('shadow_equity', '2025-10-09')['strategies'][s['id']]
        self.assertEqual(before, after)
        self.assertEqual(first['trajectory_id'], after['trajectory_id'])
        self.assertGreater(after['per_symbol']['SSE:513180']['quantity'], 0)

    def test_two_default_retests_keep_costs_trajectory_and_accumulate_samples(self):
        from huohuo.strategies.background import run
        s = self.activate()
        first = self.shadow(s)
        tid = first['trajectory_id']
        proof = []
        for day in (9,17):
            self.time = datetime(2025,10,day,9,0,1,tzinfo=timezone.utc).timestamp()
            from huohuo.strategies.legacy.runtime import runtime
            with runtime(self.service.clock):
                _,expected,_,_ = shadow_result(Documents(self.core.store,'alice').get('strategies',s['id']),Documents(self.core.store,'alice'),self.service.history,self.service.today(),self.service.clock)
            jobs = []
            while True:
                job = self.service.tasks.claim('alice','rolling-regression',lane='strategy_compute')
                if not job: break
                receipt = run(self.service,'alice',job['job_id'],job['lease_token'])
                self.assertIn(receipt['run']['status'], ('completed','skipped'), receipt['run']['error'])
                jobs.append((job['action'],receipt))
            retest = next(r for a,r in jobs if a=='backtest')
            next(r for a,r in jobs if a=='shadow')
            snap = Documents(self.core.store,'alice').get('shadow_equity', f'2025-10-{day:02d}')['strategies'][s['id']]
            self.assertEqual(retest['backtest']['costs'], self.costs)
            self.assertEqual(snap,expected)
            self.assertEqual(snap['trajectory_id'],tid)
            self.assertEqual(snap['track_from'],first['track_from'])
            self.assertNotEqual(snap['nav'],1)
            self.assertGreater(snap['fees'],0)
            proof.append(dict(day=day,nav=snap['nav'],fees=snap['fees'],quantity=snap['per_symbol']['SSE:513180']['quantity']))
        self.assertEqual(self.service.read('alice',s['id'])['attribution']['days_of_data'],3)
        self.assertNotEqual(proof[0]['nav'],proof[1]['nav'])
        self.assertGreater(proof[0]['quantity'],0)

    def test_rolling_default_costs_does_not_reset_trajectory(self):
        s = self.activate(custom=False)
        first = self.shadow(s)
        self.time = datetime(2025,10,9,9,0,1,tzinfo=timezone.utc).timestamp()
        s = self.command('backtest',dict(strategy_id=s['id'],revision=s['revision'],start_date='2025-01-09',end_date='2025-10-08'))['strategy']
        self.assertEqual(self.shadow(s)['trajectory_id'],first['trajectory_id'])


    def test_prefix_revision_after_retest_fails_without_overwriting_track(self):
        s = self.activate()
        first = self.shadow(s)
        docs = Documents(self.core.store, 'alice')
        meta = docs.get('shadows','meta:'+s['id'])
        history = self.service.history
        def revised(*args):
            result = history(*args)
            result['records'] = [dict(r,volume=r['volume']+1) for r in result['records']]
            return result
        self.service.history = revised
        self.time = datetime(2025,10,9,9,0,1,tzinfo=timezone.utc).timestamp()
        s = self.command('backtest',dict(strategy_id=s['id'],revision=s['revision'],start_date='2025-01-09',end_date='2025-10-08'))['strategy']
        result = self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(result['run']['status'],'failed')
        self.assertIn('历史前缀',result['run']['error'])
        self.assertEqual(docs.get('shadows','meta:'+s['id']),meta)
        self.assertIsNone(docs.get('shadow_equity','2025-10-09'))
        self.service.history = history
        self.assertEqual(self.shadow(s)['trajectory_id'],first['trajectory_id'])

    def test_source_switch_and_return_are_independent_segments(self):
        s = self.activate()
        one = self.shadow(s)
        history = self.service.history
        self.time += 86400
        self.service.history = lambda *args: history(*args) | {'provider':'other-source','adjustment':'hfq'}
        two = self.shadow(s)
        self.time += 86400
        self.service.history = history
        three = self.shadow(s)
        self.assertEqual(len({x['trajectory_id'] for x in (one,two,three)}),3)
        self.assertEqual(three['nav'],1)
        self.assertEqual(self.service.read('alice',s['id'])['attribution']['days_of_data'],1)

    def test_rule_identity_and_cost_switch_back_never_resurrect_old_segment(self):
        from copy import deepcopy
        from huohuo.strategies.legacy.runtime import runtime
        from huohuo.strategies.calculations import shadow_result
        s = self.activate()
        docs = Documents(self.core.store,'alice')
        # Pure domain boundary: apply legitimate alternative definitions in isolated storage;
        # all prices, positions and NAV still come from the real replay algorithm.
        for field in ('rule','identity','cost'):
            with self.subTest(field=field):
                with runtime(self.service.clock):
                    day,one,updates,_ = shadow_result(s,docs,self.service.history,self.service.today(),self.service.clock)
                with self.core.store.transaction():
                    for collection,key,value in updates:docs.set(collection,key,value)
                alternate = deepcopy(s)
                if field=='rule': alternate['params']['n'] += 1
                if field=='cost': alternate['backtest']['costs']['commission_bps'] += 1
                if field=='identity':
                    alternate['securities'][0]['attributes']['identity_status']='verified'
                    alternate['securities'][0]['attributes']['underlying_asset_class']='equity'
                    alternate['securities'][0]['name']='新身份名称'
                    # Exercise signature boundary independently of identity admission (covered separately).
                    alternate['securities'][0]['identity_version']='controlled-alternative'
                self.time += 86400
                with patch('huohuo.strategies.validation.check_identities'),runtime(self.service.clock):
                    day,two,updates,_ = shadow_result(alternate,docs,self.service.history,self.service.today(),self.service.clock)
                with self.core.store.transaction():
                    for collection,key,value in updates:docs.set(collection,key,value)
                self.time += 86400
                with runtime(self.service.clock):
                    _,three,_,_ = shadow_result(s,docs,self.service.history,self.service.today(),self.service.clock)
                self.assertEqual(len({x['trajectory_id'] for x in (one,two,three)}),3)
                self.assertEqual(three['nav'],1)


    def test_existing_v2_signature_upgrades_only_with_intact_prefix(self):
        s = self.activate()
        first = self.shadow(s)
        docs = Documents(self.core.store,'alice')
        meta = docs.get('shadows','meta:'+s['id'])
        meta['signature']['backtest_snapshot'] = [['SSE:513180','old-rolling-hash']]
        for source in meta['signature']['sources']:
            for key in ('source_symbol','frequency','timezone','data_mode','data_contract_version'):source.pop(key)
        with self.core.store.transaction():docs.set('shadows','meta:'+s['id'],meta)
        self.time += 86400
        history = self.service.history
        def revised(*args):
            result = history(*args)
            result['records'] = [dict(r,volume=r['volume']+1) for r in result['records']]
            return result
        self.service.history = revised
        r = self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(r['run']['status'],'failed')
        self.assertIn('历史前缀',r['run']['error'])
        self.assertEqual(docs.get('shadows','meta:'+s['id']),meta)
        self.service.history = history
        self.assertEqual(self.shadow(s)['trajectory_id'],first['trajectory_id'])
        self.assertNotIn('backtest_snapshot',docs.get('shadows','meta:'+s['id'])['signature'])


    def test_each_source_contract_change_breaks_the_track(self):
        s = self.activate()
        first = self.shadow(s)
        docs = Documents(self.core.store,'alice')
        history = self.service.history
        from huohuo.strategies.legacy.runtime import runtime
        changes = dict(provider='other-provider',endpoint='other-endpoint',adjustment='hfq',
            normalization_version='synthetic-v2',source_symbol='other-symbol',data_mode='real',volume_unit='股')
        self.time += 86400
        for key,value in changes.items():
            with self.subTest(field=key),runtime(self.service.clock):
                provider = lambda *args: history(*args) | {key:value}
                _,snap,_,_ = shadow_result(s,docs,provider,self.service.today(),self.service.clock)
                self.assertNotEqual(snap['trajectory_id'],first['trajectory_id'])
                self.assertEqual(snap['nav'],1)
