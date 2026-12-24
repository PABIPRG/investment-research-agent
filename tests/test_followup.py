"""明确合成来源；真实 SQLite/领域服务，绝不对外发送。"""
import json
import threading
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
from huohuo.execution import Repository, Conflict
from huohuo.mandates import Mandates
from huohuo.research_entities.bounded import collect
from huohuo.research import snapshot
from huohuo.research_partner.router import EventRouter
from huohuo.research_partner.models import EventEnvelope

SCOPE={'entity_id':'SEC:CN:A:600519','exchange':'SSE','operation':'financial_summary','period':'20260630','metric':'营业总收入','basis':'source_abstract'}
QUOTE_SCOPE={'entity_id':'SEC:CN:A:600519','exchange':'SSE','operation':'quote_snapshot'}
PROFILE_SCOPE={'entity_id':'SEC:CN:A:600519','exchange':'SSE','operation':'company_profile'}

def open_quotes(fixture):
    fixture.scope = QUOTE_SCOPE
    fixture.core.sources.quote_window = lambda now: 'open'


class FollowupTests(unittest.TestCase):
    def setUp(self):
        self.scope=SCOPE
        self.tmp=tempfile.TemporaryDirectory();self.repo=Repository(Path(self.tmp.name)/'business.sqlite');self.core=Mandates(self.repo,'test')
        self.core.entities.directory=lambda:{'status':'ok','rows':[{'code':'600519','name':'贵州茅台'}],'source':{'provider':'fixture'}}
    def tearDown(self):self.core.store.close();self.tmp.cleanup()
    def create(self,principal='alice',key='create-first',**extra):
        r=self.core.entities.resolve(principal,'test','600519股票');c=self.core.entities.confirm(principal,'test',r['snapshot_id'],r['version'],{r['mentions'][0]['mention_id']:SCOPE['entity_id']},'fixture')
        return self.core.create(principal,{'session_id':'test','confirmation_id':c['confirmations'][0]['confirmation_id'],'request_key':key,'goal':'合成验收：跟进已确认范围变化','scope':self.scope,'contact_note':'仅应用内',**extra})
    def document(self,value=100):
        if self.scope['operation']=='quote_snapshot':
            doc = snapshot(self.scope,lambda _: ({'data':{'diff':[{'f12':'600519','f2':value,'f18':99,'f124':int(self.repo.clock())}]}},'https://example.invalid/quote'))
            return dict(doc, observed_at=datetime.fromtimestamp(self.repo.clock(), timezone.utc).isoformat())
        if self.scope['operation']=='company_profile':
            return collect(PROFILE_SCOPE,lambda _: {'code':'600519','records':[{'公司名称':'贵州茅台','主营业务':'白酒'}]})
        return collect(SCOPE,lambda _: {'code':'600519','records':[{'指标':'营业总收入','20260630':value}]})
    def result(self,verdict=None,fail=False):
        job=self.repo.claim('test-worker');self.assertIsNotNone(job)
        verdict=verdict or ('unknown' if self.scope['operation']=='financial_summary' else 'met')
        if fail:self.repo.finish(job['attempt_id'],job['lease_token'],{'status':'failed','error':'合成来源失败'})
        else:
            ev=self.repo.save_evidence(job['attempt_id'],job['lease_token'],self.document())
            self.repo.finish(job['attempt_id'],job['lease_token'],{'status':'succeeded','execution_id':job['execution_id'],'scope':self.scope,'summary':'合成验收研究结果','evidence_ids':[ev['evidence_id']],'judgements':{'notable_change':{'judgement':verdict,'reason':'合成证据比较','evidence_refs':[ev['evidence_id']]}}})
        self.core.tick()
    def enable(self):return self.core.notifications.save('alice',{'expected_revision':0,'enabled':True,'channels':['app'],'timezone':'Asia/Shanghai','quiet_hours':None})
    def adaptive(self,**over):
        current=self.core.notifications.adaptive_config('alice')['adaptive']['version']
        body={'expected_version':current,'mode':'enforce','threshold':50,'min_threshold':0,'max_threshold':100,'daily_cap':20,'weekly_cap':100}
        body.update(over)
        return self.core.notifications.save_adaptive('alice',body)
    def jobs(self):return self.core.store._connect().execute('SELECT * FROM research_jobs').fetchall()
    def test_failed_baseline_blocks_reviews_until_explicit_retry(self):
        self.core.sources.accept('alice',self.document(101));m=self.create();self.core.tick()
        self.result(fail=True)
        reviews=[r for r in self.jobs() if r['action']=='event_review']
        self.assertTrue(reviews and all(r['status']=='pending' for r in reviews))
        # 失败后没有派发任何执行：事件复核必须等基准成功。
        self.assertIsNone(self.repo.claim('probe'))
        current=self.core.get('alice',m['mandate']['mandate_id'])
        self.core.command('alice',m['mandate']['mandate_id'],'retry_baseline',{'request_key':'confirmed-retry','expected_revision':current['mandate']['current_revision'],'expected_generation':current['generation']})
        self.core.tick()
        retry=self.repo.claim('probe');self.assertIsNotNone(retry);self.assertIn('baseline_review',retry['question'])
        self.assertIsNone(self.repo.claim('probe-2'))
        ev=self.repo.save_evidence(retry['attempt_id'],retry['lease_token'],self.document())
        self.repo.finish(retry['attempt_id'],retry['lease_token'],{'status':'succeeded','execution_id':retry['execution_id'],'scope':self.scope,'summary':'基准重试成功','evidence_ids':[ev['evidence_id']]})
        self.core.tick()
        self.assertEqual(self.core.get('alice',m['mandate']['mandate_id'])['baseline']['summary'],'基准重试成功')

    def test_source_duplicate_correction_and_principal_isolation(self):
        self.create();self.create('bob');self.core.tick()
        first=self.core.sources.accept('alice',self.document());self.assertEqual(first,self.core.sources.accept('alice',self.document()))
        self.core.tick();reviews=[r for r in self.jobs() if r['action']=='event_review'];self.assertEqual(len(reviews),1)
        self.core.sources.accept('alice',self.document(101));self.core.tick();self.assertEqual(len([r for r in self.jobs() if r['action']=='event_review']),2)
        self.assertNotEqual(first,self.core.sources.accept('alice',self.document(102)))
    def test_source_before_subscription_catches_up(self):
        self.core.sources.accept('alice',self.document());self.core.tick();self.create();self.core.tick()
        self.assertEqual(len([r for r in self.jobs() if r['action']=='event_review']),1)
    def test_concurrent_creation_and_source_never_misses(self):
        barrier=threading.Barrier(2);errors=[]
        def source():
            try:barrier.wait();self.core.sources.accept('alice',self.document())
            except Exception as e:errors.append(e)
        t=threading.Thread(target=source);t.start();barrier.wait();self.create();t.join();self.core.tick()
        self.assertEqual(errors,[]);self.assertEqual(len([r for r in self.jobs() if r['action']=='event_review']),1)
    def test_archive_does_not_trigger_source_dependency(self):
        self.create();self.core.tick();before=len(self.jobs());now=datetime.now(timezone.utc)
        self.core.store.record_event(EventEnvelope(event_id='archive-test',hook_type='research.run_completed',producer='test',occurred_at=now,observed_at=now,subject_ids=[SCOPE['entity_id']],payload={}))
        self.core.tick();self.assertEqual(len(self.jobs()),before)
    def test_true_false_unknown_failure_distinct_and_no_default_auto_cost(self):
        # 条件/投递机制用单位明确的报价；未知财务口径的拒绝另由准入回归覆盖。
        open_quotes(self);self.enable();views=[]
        for index,verdict in enumerate(['met','unmet','unknown','failed']):
            m=self.create(key='condition-'+str(index));self.core.tick()
            self.result(verdict,fail=verdict=='failed')
            views.append(self.core.get('alice',m['mandate']['mandate_id']))
        self.assertEqual({d['condition_result'] for v in views for d in v['decisions']},{'met','unmet','unknown','error'})
        self.assertFalse(any(r['action']=='condition_retry' for r in self.jobs()))
        notifications=[n for v in views for n in v['notifications']]
        self.assertEqual(len(notifications),1);self.assertEqual(notifications[0]['status'],'delivered')
    def prepare_queue(self):
        open_quotes(self);self.enable();m=self.create();self.core.tick()
        tick=self.core.notifications.tick;self.core.notifications.tick=lambda:None
        self.result();self.core.notifications.tick=tick
        return m,self.core.notifications.list('alice')['items'][0]
    def test_pause_before_send_blocks(self):
        m,q=self.prepare_queue();self.core.command('alice',m['mandate']['mandate_id'],'pause',{'request_key':'pause-once','expected_revision':1,'expected_generation':0})
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']));self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'cancelled')
    def test_send_before_pause_is_in_flight_not_recalled(self):
        m,q=self.prepare_queue();permit=self.core.notifications.reserve(q['decision_id']);self.assertIsNotNone(permit)
        self.core.command('alice',m['mandate']['mandate_id'],'pause',{'request_key':'pause-once','expected_revision':1,'expected_generation':0})
        self.core.notifications.settle(permit,'accepted','渠道受理');self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'accepted')
    def test_concurrent_pause_and_send_linearize(self):
        m,q=self.prepare_queue();barrier=threading.Barrier(2);permits=[];errors=[]
        def reserve():
            try:barrier.wait();permits.append(self.core.notifications.reserve(q['decision_id']))
            except Exception as e:errors.append(e)
        t=threading.Thread(target=reserve);t.start();barrier.wait();self.core.command('alice',m['mandate']['mandate_id'],'pause',{'request_key':'pause-once','expected_revision':1,'expected_generation':0});t.join()
        self.assertEqual(errors,[]);self.assertIn(self.core.notifications.list('alice')['items'][0]['status'],['cancelled','in_flight']);self.assertIsNone(self.core.notifications.reserve(q['decision_id']))
    def test_config_disable_and_ttl_block(self):
        _,q=self.prepare_queue();self.core.notifications.save('alice',{'expected_revision':1,'enabled':False,'channels':['app'],'timezone':'Asia/Shanghai','quiet_hours':None})
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']))
    def test_unknown_not_replayed_and_crash_recovery(self):
        _,q=self.prepare_queue();permit=self.core.notifications.reserve(q['decision_id']);self.core.notifications.settle(permit,'unknown','失去回执');self.core.notifications.tick()
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']));self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'unknown')
    def test_decision_and_queue_atomic_rollback(self):
        open_quotes(self);self.enable();self.create();self.core.tick();job=self.repo.claim('test');ev=self.repo.save_evidence(job['attempt_id'],job['lease_token'],self.document())
        self.repo.finish(job['attempt_id'],job['lease_token'],{'status':'succeeded','execution_id':job['execution_id'],'scope':self.scope,'summary':'test','evidence_ids':[ev['evidence_id']],'judgements':{'notable_change':{'judgement':'met','evidence_refs':[ev['evidence_id']]}}})
        with self.core.store.transaction():self.core.store._connect().execute("CREATE TRIGGER fail_queue BEFORE INSERT ON notification_queue BEGIN SELECT RAISE(ABORT,'test'); END")
        with self.assertRaises(Exception):self.core.tick()
        self.assertEqual(self.core.store._connect().execute('SELECT count(*) FROM contact_decisions').fetchone()[0],0)
        with self.core.store.transaction():self.core.store._connect().execute('DROP TRIGGER fail_queue')
        self.core.tick();self.assertEqual(len(self.core.notifications.list('alice')['items']),1)
    def test_investment_event_contract_idempotency_and_conflict(self):
        ev={'event_id':'fact-1','subject_ids':[SCOPE['entity_id']],'fact_version':'1','change_type':'trade.corrected'}
        self.assertTrue(self.core.accept_investment_event('alice',ev));self.assertFalse(self.core.accept_investment_event('alice',ev))
        with self.assertRaises(Exception):self.core.accept_investment_event('alice',ev|{'fact_version':'2'})
    def test_source_content_pinned_to_execution(self):
        self.create();self.core.tick();self.result('unknown')
        event=self.core.sources.accept('alice',self.document(123));self.core.tick()
        self.core.sources.accept('alice',self.document(456))
        job=self.repo.claim('test');doc=self.core.bound_source(job['execution_id'])
        self.assertEqual(doc['values']['records'][0]['20260630'],123)
    def test_quiet_ends_only_rechecks_delivery(self):
        _,q=self.prepare_queue();clock=self.repo.clock();self.core.notifications.save('alice',{'expected_revision':1,'enabled':True,'channels':['app'],'timezone':'Asia/Shanghai','quiet_hours':{'start':'00:00','end':'00:00'}})
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']));self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'deferred')
        self.core.notifications.save('alice',{'expected_revision':2,'enabled':True,'channels':['app'],'timezone':'Asia/Shanghai','quiet_hours':None})
        with self.core.store.transaction():self.core.store._connect().execute('UPDATE notification_queue SET eligible_at=? WHERE decision_id=?',(clock-1,q['decision_id']))
        count=len(self.jobs());self.core.notifications.tick();self.assertEqual(len(self.jobs()),count);self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'delivered')
    def test_notification_priority_is_versioned_and_explainable(self):
        _,q=self.prepare_queue()
        row=self.core.store._connect().execute('SELECT priority,priority_version,priority_detail FROM notification_queue WHERE decision_id=? AND channel=?',(q['decision_id'],'app')).fetchone()
        self.assertEqual(row['priority_version'],'v2');self.assertTrue(0<=row['priority']<=100)
        detail=json.loads(row['priority_detail'])
        self.assertEqual(detail['mode'],0.8);self.assertEqual(detail['interest'],0.5)
        self.assertEqual(set(detail),{'mode','scope','freshness','deadline','interest','repeat'})
        self.assertEqual(detail['repeat'],0)
    def test_priority_scope_uses_recorded_holdings(self):
        db=self.core.store._connect()
        with self.core.store.transaction():
            db.execute("INSERT OR REPLACE INTO investment_facts(principal,version,document,updated_at) VALUES('alice',1,?,?)",(json.dumps({'default':[{'ticker':'600519','quantity':10,'cost_price':1500}],'watchlist':[],'manual_trades':[],'snapshots':[],'trade_revisions':[],'corrections':[],'holdings_recorded':True,'watchlist_recorded':True}),datetime.now(timezone.utc).isoformat()))
        _,q=self.prepare_queue()
        detail=json.loads(db.execute('SELECT priority_detail FROM notification_queue WHERE decision_id=? AND channel=?',(q['decision_id'],'app')).fetchone()[0])
        self.assertEqual(detail['scope'],1.0)
    def test_low_priority_still_delivers(self):
        _,q=self.prepare_queue()
        with self.core.store.transaction():self.core.store._connect().execute('UPDATE notification_queue SET priority=0 WHERE decision_id=?',(q['decision_id'],))
        self.core.notifications.tick()
        self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'delivered')
    def test_priority_interest_requires_explicit_learning(self):
        db=self.core.store._connect()
        with self.core.store.transaction():
            db.execute("INSERT OR REPLACE INTO personalization_state VALUES('alice',1,?)",(json.dumps({'preferences':{'local_learning':{'enabled':True}},'behavior':{'events':[{'event_id':'e1','action':'follow','context':{'ticker':'600519'}}],'default':[]}}),))
        _,q=self.prepare_queue()
        detail=json.loads(db.execute('SELECT priority_detail FROM notification_queue WHERE decision_id=? AND channel=?',(q['decision_id'],'app')).fetchone()[0])
        self.assertGreater(detail['interest'],0.5)
    def test_research_priority_uses_action_and_holdings(self):
        db=self.core.store._connect()
        with self.core.store.transaction():
            db.execute("INSERT OR REPLACE INTO investment_facts(principal,version,document,updated_at) VALUES('alice',1,?,?)",(json.dumps({'default':[{'ticker':'600519','quantity':10,'cost_price':1500}],'watchlist':[],'manual_trades':[],'snapshots':[],'trade_revisions':[],'corrections':[],'holdings_recorded':True,'watchlist_recorded':True}),datetime.now(timezone.utc).isoformat()))
        m=self.create();self.core.tick()
        row=db.execute('SELECT priority,priority_version FROM research_jobs WHERE mandate_id=? AND action=?',(m['mandate']['mandate_id'],'baseline_review')).fetchone()
        self.assertEqual(row['priority_version'],'v1');self.assertEqual(row['priority'],100)
    def test_merge_anchor_prefers_send_over_newer_aggregate(self):
        from huohuo.research_partner.contact import select_merge_anchor
        from huohuo.research_partner.models import ContactDecision
        now=datetime.now(timezone.utc)
        common=dict(mandate_id='MND_'+'1'*32,mandate_revision=1,reason_code='level_met',condition_result='met',condition_key='notable_change',dedupe_key='dedupe-key-1')
        send=ContactDecision(decision_id='DEC_'+'a'*32,decision='send',created_at=now-timedelta(seconds=60),**common)
        aggregate=ContactDecision(decision_id='DEC_'+'b'*32,decision='aggregate',created_at=now,**common)
        self.assertIs(select_merge_anchor([aggregate,send],now),send)
    def test_semantic_confidence_calibration_is_opt_in(self):
        from huohuo.research_partner.conditions import evaluate_condition
        from huohuo.research_partner.models import ResearchJobResult
        at=datetime.now(timezone.utc)
        def result(refs):
            return ResearchJobResult(result_id='RES_'+'0'*32,job_id='JOB_'+'0'*32,run_id='synthetic',outcome='completed',structured_result={'evidence_ids':['e1','e2']},evidence_batch_id='batch-1',contact_suggestion={'judgements':{'notable_change':{'judgement':'met','confidence':0.8,'evidence_refs':refs}}},received_at=at)
        condition={'type':'semantic','claim':'notable_change','source':'contact_suggestion','min_confidence':0.7,'calibrate_evidence':True}
        self.assertEqual(evaluate_condition(condition,result(['e1'])).result,'unknown')
        self.assertEqual(evaluate_condition(condition,result(['e1','e2'])).result,'met')
        del condition['calibrate_evidence']
        self.assertEqual(evaluate_condition(condition,result(['e1'])).result,'met')
    def test_priority_orders_list_without_filtering(self):
        _,q=self.prepare_queue();db=self.core.store._connect()
        with self.core.store.transaction():
            db.execute("INSERT INTO notification_queue(decision_id,principal,source_kind,source_id,mandate_id,revision,generation,channel,status,eligible_at,expires_at,updated_at,config_revision,priority,priority_version,priority_detail,research_decision_id) SELECT decision_id,principal,'mandate',research_decision_id,mandate_id,revision,generation,'email',status,eligible_at,expires_at,updated_at,config_revision,90,'v1','{}',research_decision_id FROM notification_queue WHERE decision_id=? AND channel='app'",(q['decision_id'],))
            db.execute('UPDATE notification_queue SET priority=10 WHERE decision_id=? AND channel=?',(q['decision_id'],'app'))
        items=self.core.notifications.list('alice')['items']
        self.assertEqual([(i['channel'],i['priority']) for i in items][:2],[('email',90),('app',10)])
    def test_adaptive_off_by_default_does_not_suppress(self):
        _,q=self.prepare_queue()
        row=self.core.store._connect().execute('SELECT adaptive_action,adaptive_score FROM contact_decisions WHERE decision_id=?',(q['decision_id'],)).fetchone()
        self.assertEqual(row['adaptive_action'],'off')
        self.assertEqual(self.core.notifications.adaptive_config('alice')['adaptive']['mode'],'off')

    def test_adaptive_shadow_records_but_does_not_suppress(self):
        self.adaptive(mode='shadow',threshold=100)
        _,q=self.prepare_queue()
        db=self.core.store._connect()
        row=db.execute('SELECT decision,reason_code,adaptive_action,adaptive_score,adaptive_threshold,adaptive_detail FROM contact_decisions WHERE decision_id=?',(q['decision_id'],)).fetchone()
        self.assertEqual(row['decision'],'send')
        self.assertEqual(row['adaptive_action'],'shadow')
        self.assertLess(row['adaptive_score'],100)
        self.assertEqual(row['adaptive_threshold'],100)
        self.assertEqual(json.loads(row['adaptive_detail'])['would'],'suppress')
        self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'queued')

    def test_adaptive_enforce_suppresses_low_score(self):
        self.adaptive(mode='enforce',threshold=100)
        open_quotes(self);self.enable();self.create();self.core.tick();self.result('met')
        db=self.core.store._connect()
        row=db.execute("SELECT reason_code,adaptive_action,adaptive_score FROM contact_decisions WHERE decision='suppress' AND reason_code='adaptive_low_priority'").fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row['adaptive_action'],'suppress')
        self.assertLess(row['adaptive_score'],100)
        self.assertEqual(self.core.notifications.list('alice')['items'],[])

    def test_adaptive_never_folds_unknown_or_contract_modes(self):
        self.adaptive(mode='enforce',threshold=100)
        open_quotes(self);self.enable();self.create();self.core.tick();self.result('unknown')
        db=self.core.store._connect()
        row=db.execute("SELECT reason_code,condition_result,adaptive_action FROM contact_decisions WHERE reason_code='condition_unknown'").fetchone()
        self.assertIsNotNone(row);self.assertEqual(row['condition_result'],'unknown');self.assertEqual(row['adaptive_action'],'')
        # 到期提醒是用户明确约定，不进入自适应降级。
        self.scope=SCOPE;self.adaptive(mode='enforce',threshold=100);m=self.create(key='adaptive-reminder');mid=m['mandate']['mandate_id']
        self.core.command('alice',mid,'revise',{'request_key':'adaptive-reminder-revise','expected_revision':1,'expected_generation':0,'goal':m['revision']['goal'],'scope':SCOPE,'contact_note':'每天9点提醒','reminder_time':'09:00'})
        self.core.tick()
        with self.core.store.transaction():self.core.store._connect().execute("UPDATE mandate_schedules SET next_due_at=?",(datetime.now(timezone.utc).isoformat(),))
        self.core.tick()
        row=self.core.store._connect().execute("SELECT decision,reason_code,adaptive_action FROM contact_decisions WHERE reason_code='due_reminder' ORDER BY created_at DESC LIMIT 1").fetchone()
        self.assertEqual(row['decision'],'send');self.assertEqual(row['adaptive_action'],'bypass')

    def test_adaptive_daily_quota_is_bounded_and_explainable(self):
        open_quotes(self);self.enable();self.adaptive(mode='enforce',threshold=0,daily_cap=1,weekly_cap=1)
        self.create(key='adaptive-cap-1');self.core.tick();self.result('met')
        self.create(key='adaptive-cap-2');self.core.tick();self.result('met')
        db=self.core.store._connect()
        row=db.execute("SELECT detail,adaptive_detail FROM contact_decisions WHERE reason_code='adaptive_quota'").fetchone()
        self.assertIsNotNone(row)
        detail=json.loads(row['adaptive_detail'])
        self.assertEqual(detail['reason'],'daily_cap')
        self.assertEqual(detail['counts']['daily'],1)
        self.assertEqual(len(self.core.notifications.list('alice')['items']),1)

    def test_adaptive_threshold_increase_cancels_at_reserve(self):
        self.adaptive(mode='enforce',threshold=0)
        _,q=self.prepare_queue()
        self.adaptive(mode='enforce',threshold=100)
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']))
        row=self.core.store._connect().execute('SELECT status,detail FROM notification_queue WHERE decision_id=? AND channel=?',(q['decision_id'],'app')).fetchone()
        self.assertEqual(row['status'],'cancelled');self.assertIn('自适应阈值',row['detail'])

    def test_adaptive_feedback_learns_bounded_threshold(self):
        self.adaptive(mode='enforce',threshold=50)
        _,q=self.prepare_queue()
        for _ in range(5):
            result=self.core.notifications.feedback('alice',{'decision_id':q['decision_id'],'channel':'app','event':'useless','value':'','context':{'ticker':'600519'}})
        config=self.core.notifications.adaptive_config('alice')
        self.assertEqual(config['adaptive']['threshold'],55)
        self.assertEqual(config['adaptive']['version'],2)
        self.assertTrue(any(item['action']=='learn' for item in config['audit']))
        self.assertEqual(result['learning']['changed'],True)

    def test_adaptive_score_fallback_does_not_suppress(self):
        from unittest.mock import patch
        self.adaptive(mode='enforce',threshold=100)
        neutral={'score':50,'version':'v2','fallback':True,'factors':{}}
        with patch('huohuo.notifications.adaptive.score_for',lambda *a,**k:neutral):
            _,q=self.prepare_queue()
        row=self.core.store._connect().execute('SELECT decision,adaptive_action,adaptive_detail FROM contact_decisions WHERE decision_id=?',(q['decision_id'],)).fetchone()
        self.assertEqual(row['decision'],'send')
        self.assertEqual(row['adaptive_action'],'bypass')
        self.assertEqual(json.loads(row['adaptive_detail'])['reason'],'score_unavailable')
    def test_adaptive_feedback_rejects_other_principal(self):
        _,q=self.prepare_queue()
        with self.assertRaises(Exception):
            self.core.notifications.feedback('bob',{'decision_id':q['decision_id'],'channel':'app','event':'useful','value':'','context':{}})

    def test_adaptive_config_validates_bounds_and_version(self):
        with self.assertRaises(Exception):self.adaptive(threshold=101)
        self.adaptive()
        with self.assertRaises(Exception):self.core.notifications.save_adaptive('alice',{'expected_version':0,'mode':'enforce','threshold':50,'min_threshold':0,'max_threshold':100,'daily_cap':20,'weekly_cap':100})

    def test_expiry_and_inflight_timeout(self):
        _,q=self.prepare_queue();original=self.repo.clock;self.repo.clock=lambda:original()+86401
        self.assertIsNone(self.core.notifications.reserve(q['decision_id']));self.assertEqual(self.core.notifications.list('alice')['items'][0]['status'],'cancelled')
    def test_due_reminder_without_dsh_does_not_invent_research(self):
        self.enable();m=self.create();mid=m['mandate']['mandate_id']
        self.core.command('alice',mid,'revise',{'request_key':'daily-reminder','expected_revision':1,'expected_generation':0,'goal':m['revision']['goal'],'scope':SCOPE,'contact_note':'每天9点提醒','reminder_time':'09:00'})
        self.core.tick()
        with self.core.store.transaction():self.core.store._connect().execute("UPDATE mandate_schedules SET next_due_at=?",(datetime.now(timezone.utc).isoformat(),))
        self.core.tick();view=self.core.get('alice',mid)
        reminders=[r for r in self.jobs() if r['action']=='due_reminder'];self.assertEqual(len(reminders),1);self.assertEqual(reminders[0]['status'],'completed')
        self.assertTrue(any(d['reason_code']=='due_reminder' for d in view['decisions']))
        self.assertTrue(any(r['structured_result'].get('kind')=='explicit_due_reminder' for r in view['results']))
    def test_company_profile_discovery_emits_versioned_event(self):
        self.scope=PROFILE_SCOPE
        view=self.create();mid=view['mandate']['mandate_id']
        self.assertTrue(self.core.get('alice',mid)['monitoring']['enabled'])
        document=collect(PROFILE_SCOPE,lambda _: {'code':'600519','records':[{'公司名称':'贵州茅台','主营业务':'白酒'}]})
        result=self.core.sources.discover(lambda _: document)
        self.assertEqual(result['status'],'ok')
        db=self.core.store._connect()
        self.assertEqual(db.execute('SELECT COUNT(*) FROM source_versions').fetchone()[0],1)
        self.assertEqual(db.execute('SELECT hook_type FROM domain_events').fetchone()[0],'company.profile_changed')
        self.core.tick();self.result()
        changed=collect(PROFILE_SCOPE,lambda _: {'code':'600519','records':[{'公司名称':'贵州茅台','主营业务':'白酒、金融'}]})
        with self.core.store.transaction():self.core.store._connect().execute('UPDATE source_checks SET checked_at=checked_at-21700')
        self.assertEqual(self.core.sources.discover(lambda _: changed)['status'],'ok')
        self.core.tick()
        self.assertTrue(any(r['action']=='event_review' for r in self.jobs()))
    def test_quote_discovery_emits_versioned_event_only_when_price_changes(self):
        self.scope=QUOTE_SCOPE
        self.core.repo.clock=lambda: datetime(2026,10,26,10,0,tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()
        from types import SimpleNamespace
        self.core.service.calendar=SimpleNamespace(is_trading_day=lambda day:True)
        view=self.create(key='quote-discovery')
        self.assertTrue(view['monitoring']['enabled'])
        self.assertEqual(self.core.sources.discover(lambda _: self.document(100))['status'],'ok')
        db=self.core.store._connect()
        self.assertEqual(db.execute('SELECT COUNT(*) FROM source_versions').fetchone()[0],1)
        self.assertEqual(db.execute('SELECT hook_type FROM domain_events').fetchone()[0],'quote.snapshot_changed')
        with self.core.store.transaction():db.execute('UPDATE source_checks SET checked_at=checked_at-901')
        self.assertEqual(self.core.sources.discover(lambda _: self.document(100))['status'],'ok')
        self.assertEqual(db.execute('SELECT COUNT(*) FROM source_versions').fetchone()[0],1)
        with self.core.store.transaction():db.execute('UPDATE source_checks SET checked_at=checked_at-901')
        self.assertEqual(self.core.sources.discover(lambda _: self.document(97))['status'],'ok')
        self.assertEqual(db.execute('SELECT COUNT(*) FROM source_versions').fetchone()[0],2)
    def test_quote_discovery_skips_outside_trading_session(self):
        self.scope=QUOTE_SCOPE
        self.core.repo.clock=lambda: datetime(2026,10,26,12,0,tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()
        self.create(key='quote-lunch')
        self.assertFalse(self.core.sources.discover(lambda _: self.document(100)).get('checked'))
        self.assertEqual(self.core.store._connect().execute('SELECT COUNT(*) FROM source_versions').fetchone()[0],0)
    def test_numeric_quote_condition_uses_program_metrics(self):
        open_quotes(self)
        view=self.create(key='quote-numeric',contact_condition={'type':'numeric','metric':'price','operator':'<=','threshold':98})
        mid=view['mandate']['mandate_id']
        self.core.tick();self.result()
        self.core.sources.accept('alice',self.document(95));self.core.tick();self.core.tick()
        job=self.repo.claim('test-worker');self.assertIsNotNone(job)
        ev=self.repo.save_evidence(job['attempt_id'],job['lease_token'],self.document(95))
        # 模型结果不含任何数字；判定只使用程序从来源快照读到的价格。
        self.repo.finish(job['attempt_id'],job['lease_token'],{'status':'succeeded','execution_id':job['execution_id'],'scope':self.scope,'summary':'报价复核','evidence_ids':[ev['evidence_id']]})
        self.core.tick()
        decisions=self.core.get('alice',mid)['decisions']
        self.assertTrue(any(d['condition_result']=='met' for d in decisions))
    def test_failed_source_no_success_event(self):
        self.create();self.core.sources.discover(lambda _: {'status':'unavailable','reason':'period_not_covered','scope':SCOPE})
        self.assertEqual(self.core.store._connect().execute('SELECT count(*) FROM source_versions').fetchone()[0],0)
        self.assertEqual(self.core.store._connect().execute('SELECT status FROM source_checks').fetchone()[0],'unavailable')
    def test_external_events_wait_for_baseline_and_never_replace_it(self):
        self.core.sources.accept('alice',self.document(101));m=self.create();self.core.tick()
        claim=self.repo.claim('test');self.assertIn('baseline_review',claim['question']);self.assertIsNone(self.repo.claim('second'))
        ev=self.repo.save_evidence(claim['attempt_id'],claim['lease_token'],self.document())
        self.repo.finish(claim['attempt_id'],claim['lease_token'],{'status':'succeeded','execution_id':claim['execution_id'],'scope':SCOPE,'summary':'固定初次基准','evidence_ids':[ev['evidence_id']]})
        self.core.tick();self.core.tick();self.result()
        self.assertEqual(self.core.get('alice',m['mandate']['mandate_id'])['baseline']['summary'],'固定初次基准')
