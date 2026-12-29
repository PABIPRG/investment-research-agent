"""定向事件只读目标依赖，广播和业务校验仍走同一条路由。"""
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from huohuo.research_partner.models import EventEnvelope
from test_source_agreements import Agreements, SCOPE


class DirectedDependencyTests(Agreements):
    def reminder(self, name, at="09:00"):
        return self.create(name, rule={"mode": "due_reminder", "time": at, "trading_days_only": False})

    def record(self, key, hook="schedule.due", subjects=(SCOPE["entity_id"],), **payload):
        now = datetime.now(timezone.utc)
        return self.store.record_event(EventEnvelope(
            event_id=key, hook_type=hook, producer="fixture", occurred_at=now, observed_at=now,
            subject_ids=list(subjects), payload=payload,
        ))

    def jobs(self):
        return [tuple(row) for row in self.store._connect().execute(
            "SELECT trigger_event_id, mandate_id, action FROM research_jobs"
        )]

    def test_claim_reads_only_the_due_dependency_and_completes_once(self):
        start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=1)
        self.core.repo.clock = lambda: start.timestamp()  # 上海时间 08:00
        target = self.reminder("已到期")
        self.reminder("同证券，尚未到期", "10:00")
        self.core.repo.clock = lambda: start.timestamp() + 3601
        body = {"worker_id": "test", "admission_policy": "hook-model-gate-v1"}
        with patch.object(self.store, "_dependency_from_row", wraps=self.store._dependency_from_row) as read:
            for _ in range(2):
                self.assertEqual(self.call("/worker/claim", body, "worker-secret"), (200, None))
        self.assertEqual([call.args[0]["mandate_id"] for call in read.call_args_list], [target])
        db = self.store._connect()
        self.assertEqual([tuple(row) for row in db.execute(
            "SELECT mandate_id, action, status, outcome FROM research_jobs JOIN research_job_results USING(job_id)"
        )], [(target, "due_reminder", "completed", "completed")])
        self.assertIsNone(db.execute("SELECT 1 FROM executions").fetchone())

    def test_schedule_keeps_revision_status_subject_binding_and_deduplication(self):
        target, paused = self.reminder("有效"), self.reminder("暂停")
        self.store._connect().execute("UPDATE mandates SET status='paused' WHERE mandate_id=?", (paused,))
        dep, = self.store.list_dependencies(target)
        self.store.replace_active_dependencies(target, 1, [
            dep.model_copy(update={"dependency_id": key}) for key in ("match-one", "match-two")
        ])
        due = {"mandate_id": target, "revision": 1, "mode": "due_reminder"}
        self.record("wrong-revision", **dict(due, revision=2))
        self.record("paused", **dict(due, mandate_id=paused))
        self.record("wrong-subject", subjects=["SEC:CN:A:600000"], **due)
        self.record("conflict", bound_mandate_id=paused, **due)
        self.assertTrue(self.record("valid", **due))
        self.assertFalse(self.record("valid", **due))
        self.assertEqual(self.core.event_router().route(), 1)
        self.assertEqual(self.jobs(), [("valid", target, "due_reminder")])
        self.assertFalse(self.store.list_inbox(status="failed"))

    def test_explicit_source_binding_narrows_reads_but_plain_mandate_id_does_not(self):
        first, second = self.create("甲"), self.create("乙")
        dep, = self.store.list_dependencies(first)
        self.record("bound", dep.hook_type, bound_mandate_id=first, principal="owner", scope_key=dep.scope_key)
        with patch.object(self.store, "_dependency_from_row", wraps=self.store._dependency_from_row) as read:
            self.assertEqual(self.core.event_router().route(), 1)
        self.assertEqual([call.args[0]["mandate_id"] for call in read.call_args_list], [first])
        self.record("broadcast", dep.hook_type, mandate_id=first)
        self.record("wrong-owner", dep.hook_type, bound_mandate_id=first, principal="other")
        self.record("wrong-scope", dep.hook_type, bound_mandate_id=first, scope_key="another")
        self.record("wrong-hook", "other.hook", bound_mandate_id=first)
        self.record("SRC_outdated", dep.hook_type, bound_mandate_id=first)
        self.assertEqual(self.core.event_router().route(), 2)
        self.assertCountEqual(self.jobs(), [("bound", first, "event_review"), ("broadcast", first, "event_review"),
                                            ("broadcast", second, "event_review")])
        self.assertFalse(self.store.list_inbox(status="failed"))

    def test_global_and_typed_dependencies_still_require_an_active_match(self):
        target = self.create("行情")
        dep, = self.store.list_dependencies(target)
        self.store.replace_active_dependencies(target, 1, [
            dep.model_copy(update={"dependency_id": "global-typed", "subject_id": None, "event_type": "quote"}),
            dep.model_copy(update={"dependency_id": "inactive", "active": False}),
        ])
        self.record("missing-type", dep.hook_type, bound_mandate_id=target)
        self.record("bad-type", dep.hook_type, bound_mandate_id=target, event_type=["quote"])
        self.record("other-type", dep.hook_type, bound_mandate_id=target, event_type="other")
        self.record("match", dep.hook_type, subjects=[], bound_mandate_id=target, event_type="quote")
        self.assertEqual(self.core.event_router().route(), 1)
        self.assertEqual(self.jobs(), [("match", target, "event_review")])
        self.assertFalse(self.store.list_inbox(status="failed"))

    def test_malformed_targets_neither_dispatch_nor_fail_the_inbox(self):
        target = self.reminder("日程")
        source, = self.store.list_dependencies(self.create("行情"))
        invalid = ([target], {"id": target}, 2**100, [], {}, False, 0)
        for n, value in enumerate(invalid):
            self.record(f"schedule-{n}", mandate_id=value, revision=1, mode="due_reminder")
            self.record(f"source-{n}", source.hook_type, bound_mandate_id=value)
        self.assertEqual(self.core.event_router().route(), 0)
        self.assertEqual(self.jobs(), [])
        self.assertEqual(len(self.store.list_inbox(status="processed")), 2 * len(invalid))
