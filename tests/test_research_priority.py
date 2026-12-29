"""研究任务的优先级、账本读取和路由边界，使用隔离的合成业务库。"""
import json
import sqlite3
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from itertools import count
from pathlib import Path

from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_partner.commands import MandateCreateRequest
from huohuo.research_partner.models import EventEnvelope
from huohuo.research_partner.publisher import OutboxPublisher
from huohuo.research_partner.research_priority import score_for


class ResearchPriorityTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.core = Mandates(Repository(Path(directory.name) / "business.sqlite"), "test")
        self.store = self.core.store
        self.addCleanup(self.store.close)
        self.db = self.store._connect()
        self.router = self.core.event_router()
        self.start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        self.core.repo.clock = self.start.timestamp
        self.clock = count()
        self.router._now = self.now

    def now(self):
        return self.start + timedelta(seconds=next(self.clock))

    def save(self, principal, version, *, held=(), watched=()):
        document = json.dumps({
            "default": [{"ticker": code} for code in held],
            "watchlist": [{"ticker": code} for code in watched],
        })
        with self.store.transaction():
            self.store.repositories.investment.save_facts(
                principal, version, document, self.now().isoformat()
            )

    def enqueue(self, principal="alice", code="600519"):
        entity = f"SEC:CN:A:{code}"
        request = MandateCreateRequest(
            goal="合成研究", scope={"entity_id": entity, "exchange": "SSE", "operation": "quote_snapshot"},
            subjects=[{"entity_id": entity}], triggers=[{"hook_type": "fixture.changed"}],
            idempotency_key=f"test-create-{next(self.clock)}",
        )
        with self.store.transaction():
            result = self.core.service.create(self.core.context(principal), request)
            mid = result["mandate"]["mandate_id"]
            self.store.repositories.mandates.ensure_generation(mid)
            self.assertEqual(OutboxPublisher(self.store, now=self.now).publish(), 1)
        return mid

    def priorities(self):
        return [tuple(row) for row in self.db.execute(
            "SELECT priority, priority_version FROM research_jobs ORDER BY rowid"
        )]

    def test_batch_reads_one_document_per_owner_and_keeps_dispatch_order(self):
        self.save("alice", 7, held=["600519"], watched=["600519", "600001"])
        self.save("bob", 7, watched=["600519"])
        other = self.enqueue("bob", "600001")
        held = self.enqueue()
        watched = self.enqueue("bob")
        alternate = self.enqueue("alice", "600001")
        now = self.now()
        self.store.record_event(EventEnvelope(
            event_id="fixture-update", hook_type="fixture.changed", producer="test",
            occurred_at=now, observed_at=now, subject_ids=["SEC:CN:A:600519"], payload={"principal": "alice"},
        ))
        statements = []
        with self.store.transaction():
            self.db.set_trace_callback(statements.append)
            try:
                self.assertEqual(self.router.route(), 5)
            finally:
                self.db.set_trace_callback(None)
        ready = self.store.repositories.jobs.ready(self.now().isoformat())
        self.assertEqual(
            [(r["mandate_id"], r["action"], r["priority"], r["priority_version"]) for r in ready],
            [(held, "baseline_review", 100, "v1"), (watched, "baseline_review", 88, "v1"),
             (alternate, "baseline_review", 88, "v1"), (held, "event_review", 88, "v1"),
             (other, "baseline_review", 76, "v1")],
        )
        reads = [s.lower() for s in statements if "from investment_facts" in s.lower()]
        self.assertEqual(sum("document" in s or "*" in s for s in reads), 2, reads)
        self.assertEqual(len(reads), 5, reads)

    def enqueue_with_change(self, version):
        self.save("alice", 1, held=["600519"])
        self.enqueue()
        second = self.enqueue()

        def change(event, mandate):
            if mandate.mandate_id == second:
                self.save("alice", version, watched=["600519"])
            return event.event_id

        self.router.baseline_key = change

    def test_changes_within_route_refresh_the_tickers(self):
        self.enqueue_with_change(version=2)
        self.enqueue()
        with self.store.transaction():
            self.assertEqual(self.router.route(), 3)
        self.assertEqual(self.priorities(), [(100, "v1"), (88, "v1"), (88, "v1")])

    def test_route_without_snapshot_does_not_reuse_even_a_matching_version(self):
        self.enqueue_with_change(version=1)
        self.assertEqual(self.router.route(), 2)
        self.assertEqual(self.priorities(), [(100, "v1"), (88, "v1")])

    def test_independent_routes_in_one_transaction_do_not_share_tickers(self):
        with self.store.transaction():
            self.save("alice", 1, held=["600519"])
            self.enqueue()
            self.assertEqual(self.router.route(), 1)
            self.save("alice", 1, watched=["600519"])
            self.enqueue()
            self.assertEqual(self.router.route(), 1)
        self.assertEqual(self.priorities(), [(100, "v1"), (88, "v1")])

    def test_router_reuse_after_rollback_does_not_reuse_uncommitted_facts(self):
        self.enqueue()
        with self.assertRaisesRegex(RuntimeError, "rollback"):
            with self.store.transaction():
                self.save("alice", 1, held=["600519"])
                self.assertEqual(self.router.route(), 1)
                self.assertEqual(self.priorities(), [(100, "v1")])
                raise RuntimeError("rollback")
        with self.store.transaction():
            self.save("alice", 1, watched=["600519"])
            self.assertEqual(self.router.route(), 1)
        self.assertEqual(self.priorities(), [(88, "v1")])

    def test_transient_read_error_only_falls_back_for_one_job(self):
        self.save("alice", 1, watched=["600519"])
        self.enqueue()
        self.enqueue()
        fail = True

        def deny_once(action, table, column, database, trigger):
            nonlocal fail
            if fail and action == sqlite3.SQLITE_READ and table == "investment_facts":
                fail = False
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK

        with self.store.transaction():
            self.db.set_authorizer(deny_once)
            try:
                self.assertEqual(self.router.route(), 2)
            finally:
                self.db.set_authorizer(None)
        self.assertEqual(self.priorities(), [(50, "v1"), (88, "v1")])

    def test_direct_scoring_preserves_missing_and_malformed_document_fallback(self):
        mandate = self.store.get_mandate_internal(self.enqueue())
        for text, expected in [(None, 76), ("{", 76), ("[]", 76),
                               ('{"default":null,"watchlist":[null,{},{"ticker":600519}]}', 88)]:
            with self.subTest(text=text):
                if text is not None:
                    with self.store.transaction():
                        self.store.repositories.investment.save_facts("alice", 1, text, "fixture")
                result = score_for(self.store, mandate, 1, "baseline_review")
                self.assertEqual((result["score"], result["version"]), (expected, "v1"))
