"""适配器专有的故障注入，业务契约另见 test_storage_contract。"""
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_partner.adapters import open_ledger
from huohuo.research_partner.adapters.sqlite.codec import _loads, _parse
from huohuo.research_partner.errors import InvalidRequest, StorageCorruption, StorageUnavailable
from huohuo.research_partner.ports import BusinessStore
from huohuo.server import Service


class SQLiteFailureTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "business.sqlite3"

    def open_store(self):
        store = Mandates(Repository(self.path), "instance").store
        self.addCleanup(store.close)
        return store

    def test_service_uses_one_factory_and_releases_startup_and_request_connections(self):
        opened = []
        def factory(path):
            self.assertEqual(path, self.path)
            store = open_ledger(path)
            opened.append(store)
            self.addCleanup(store.close)
            return store

        config = {"host": "127.0.0.1", "port": 0, "principal": "owner", "database": str(self.path)}
        with Service(config, storage_factory=factory) as server:
            store, = opened
            self.assertIsInstance(store, BusinessStore)
            for current in (server.repo.core_store, server.mandates.store, server.strategies.store,
                            server.data_plane_registry.store, server.deliverables.ledger.store):
                self.assertIs(current, store)
            self.assertEqual(store._connections, [])
            server.repo.recent("owner")
            self.assertEqual(len(store._connections), 1)
        self.assertEqual(store._connections, [])

        def incomplete(repo, instance):
            repo.activate()
            raise RuntimeError("failed during assembly")

        with patch("huohuo.server.Mandates", side_effect=incomplete):
            with self.assertRaisesRegex(RuntimeError, "during assembly"):
                Service(config, storage_factory=factory)
        self.assertEqual(len(opened), 2)
        self.assertEqual(opened[-1]._connections, [])

    def test_invalid_database_does_not_become_a_new_instance(self):
        raw = b"incorrect database format" * 16
        self.path.write_bytes(raw)
        with self.assertRaises(StorageCorruption):
            Repository(self.path)
        self.assertEqual(self.path.read_bytes(), raw)

    def test_damaged_stored_fields_are_not_invalid_user_input(self):
        for parse in (lambda: _loads("{", {}), lambda: _parse("not-a-time")):
            with self.assertRaises(StorageCorruption):
                parse()
        self.assertEqual(_loads(None, []), [])
        self.assertIsNone(_parse(None))

    def test_writer_contention_reports_unavailable_and_retry_is_clean(self):
        store = self.open_store()
        other = self.open_store()
        other._connect().execute("PRAGMA busy_timeout=10")
        with store.transaction():
            with self.assertRaises(StorageUnavailable) as failed:
                with other.transaction():
                    self.fail("a competing writer cannot enter")
            self.assertIsInstance(failed.exception.__cause__, sqlite3.OperationalError)
            self.assertFalse(other.in_transaction)
        with other.transaction():
            other.repositories.sources.save_operation("owner", "done", "hash", "{}", "now")
        self.assertEqual(store.repositories.sources.operation("owner", "done")[0], "hash")

    def test_forced_rollback_cannot_resume_writing_or_run_a_commit_hook(self):
        store = self.open_store()
        sources = store.repositories.sources
        store._connect().execute("""
            CREATE TEMP TRIGGER stop_write BEFORE INSERT ON data_source_operations
            WHEN NEW.request_id='fail' BEGIN SELECT RAISE(ROLLBACK, 'rejected'); END
        """)
        hooks = []
        with self.assertRaises(StorageUnavailable):
            with store.transaction():
                store.before_commit("test", lambda: hooks.append("called"))
                with self.assertRaises(InvalidRequest):
                    with store.transaction():
                        sources.save_operation("owner", "fail", "a", "{}", "now")
                with self.assertRaises(StorageUnavailable):
                    sources.save_operation("owner", "leaked", "b", "{}", "now")
                with self.assertRaises(StorageUnavailable):
                    with store.transaction():
                        self.fail("a savepoint must not start a new transaction")
        self.assertEqual(hooks, [])
        self.assertIsNone(sources.operation("owner", "leaked"))
        with store.transaction():
            sources.save_operation("owner", "ok", "c", "{}", "now")
        self.assertEqual(sources.operation("owner", "ok")[0], "c")
