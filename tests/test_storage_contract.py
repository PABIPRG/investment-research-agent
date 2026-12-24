"""跨领域的行为契约。新后端应能复用这些测试，不用检查驱动私有状态。"""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_partner.errors import Conflict, StorageUnavailable
from huohuo.strategies.storage import Documents


SCOPE = {"entity_id": "SEC:CN:A:002518", "exchange": "SZSE", "operation": "quote_snapshot"}


class StorageContractTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "business.sqlite3"
        self.ledger = Repository(self.path)
        self.store = Mandates(self.ledger, "instance").store
        self.addCleanup(self.store.close)
        self.repos = self.store.repositories

    def create(self, key="first"):
        return self.ledger.create("owner", key, SCOPE, "测试行情")

    def test_rollback_covers_ledger_and_source_repositories(self):
        calls = []
        with self.assertRaisesRegex(RuntimeError, "abort"):
            with self.store.transaction():
                self.create()
                self.repos.sources.save_operation("owner", "m", "hash", "{}", "2026-12-01")
                self.store.before_commit("one", lambda: calls.append(1))
                raise RuntimeError("abort")
        self.assertEqual(calls, [])
        self.assertIsNone(self.repos.sources.operation("owner", "m"))
        self.assertEqual(self.ledger.recent("owner")["executions"], [])
        with self.store.transaction():
            view = self.create()
            self.repos.sources.save_operation("owner", "m", "hash", "{}", "2026-12-01")
            self.store.before_commit("one", lambda: calls.append(2))
            self.store.before_commit("one", lambda: calls.append(3))
        self.assertEqual(calls, [3])
        self.store.close_current_connection()
        self.assertEqual(self.repos.sources.operation("owner", "m")[0], "hash")
        self.assertEqual(self.create(), view)

    def test_failed_nested_command_cannot_be_committed_by_outer_caller(self):
        with self.store.transaction():
            self.repos.sources.save_operation("owner", "allowed", "hash", "{}", "2026-12-01")
            with self.assertRaisesRegex(ValueError, "rejected"):
                with self.store.transaction():
                    self.create("refused")
                    self.store.before_commit("bad", lambda: self.fail("discard failed callbacks"))
                    raise ValueError("rejected")
        self.assertEqual(self.ledger.recent("owner")["executions"], [])
        self.assertIsNotNone(self.repos.sources.operation("owner", "allowed"))

    def test_interrupt_and_commit_callback_failure_leave_transaction_reusable(self):
        def fail():
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            with self.store.transaction():
                self.create()
                self.store.before_commit("fail", fail)
        self.assertFalse(self.store.in_transaction)
        self.assertEqual(self.ledger.recent("owner")["executions"], [])
        self.create()

    def test_snapshot_is_stable_and_does_not_hold_a_writer(self):
        def other_thread():
            try:
                with self.store.transaction():
                    self.repos.sources.save_operation("owner", "m", "hash", "{}", "2026-12-01")
            finally:
                self.store.close_current_connection()
        with ThreadPoolExecutor(max_workers=1) as pool:
            with self.store.read_snapshot():
                self.assertIsNone(self.repos.sources.operation("owner", "m"))
                pool.submit(other_thread).result(timeout=4)
                self.assertIsNone(self.repos.sources.operation("owner", "m"))
                with self.assertRaises(StorageUnavailable):
                    self.repos.sources.save_operation("owner", "forbidden", "hash", "{}", "2026-12-01")
        self.assertIsNone(self.repos.sources.operation("owner", "forbidden"))
        self.assertEqual(self.repos.sources.operation("owner", "m")[0], "hash")

    def test_read_result_remains_usable_after_release(self):
        ident = self.create()["execution_id"]
        row = self.repos.executions.owned(ident, "owner")
        self.store.close_current_connection()
        self.assertEqual(dict(row)["principal"], "owner")
        self.assertEqual(row["id"], row[0])
        self.assertEqual(len(row.keys()), len(tuple(row)))
        self.assertFalse(hasattr(row, "execute"))
        self.assertIsNone(self.repos.executions.owned(ident, "other"))

    def test_no_implicit_write_and_conflict_does_not_replace_an_existing_receipt(self):
        def save(digest):
            self.repos.sources.save_operation("owner", "op", digest, "{}", "2026-12-01")

        with self.assertRaises(StorageUnavailable):
            save("no-session")
        self.assertIsNone(self.repos.sources.operation("owner", "op"))
        with self.store.transaction():
            save("first")
        with self.assertRaises(Conflict):
            with self.store.transaction():
                save("replacement")
        self.assertEqual(self.repos.sources.operation("owner", "op")["payload_digest"], "first")

    def test_document_mutations_hold_the_write_lock_and_join_outer_rollback(self):
        docs = Documents(self.store, "owner")
        docs.set("example", "id", {"n": 0})

        def increment(value):
            self.assertTrue(self.store.in_write_transaction)
            return {"n": value["n"] + 1}

        docs.mutate("example", "id", increment)
        with self.assertRaisesRegex(ValueError, "aborted"):
            with self.store.transaction():
                docs.update("example", "id", n=3)
                docs.delete("example", "id")
                self.assertIsNone(docs.get("example", "id"))
                raise ValueError("aborted")
        self.assertEqual(docs.get("example", "id"), {"n": 1})

    def test_worker_can_reconnect_after_stopped_store_is_activated_again(self):
        def lookup():
            return self.repos.sources.operation("owner", "missing")

        with ThreadPoolExecutor(max_workers=1) as pool:
            self.assertIsNone(pool.submit(lookup).result(timeout=4))
            self.store.close()
            self.ledger.activate()
            self.assertIsNone(pool.submit(lookup).result(timeout=4))

    def test_ledger_accepts_an_injected_storage_without_opening_a_database(self):
        @contextmanager
        def read():
            yield
        queries = SimpleNamespace(executions=SimpleNamespace(recent=lambda *args, **kwargs: []))
        fake = SimpleNamespace(repositories=queries, read_snapshot=read,
                               close_current_connection=lambda: None, in_transaction=False)
        unused = self.path.parent / "unused.db"
        ledger = Repository(unused, storage_factory=lambda path: fake)
        self.assertEqual(ledger.recent("owner")["executions"], [])
        self.assertFalse(unused.exists())
