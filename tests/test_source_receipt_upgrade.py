"""Exercise a real 035 database, its automatic backup and a failed upgrade."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from huohuo.contracts import Invalid, canonical
from huohuo.data_plane import DataGateway
from huohuo.execution import digest
from huohuo.research_partner.adapters import sqlite_store as sql
from test_source_connections import SourceCase
from test_source_delivery import RIGHTS
from test_source_gateway import Synthetic, daily


class ReceiptUpgrade(SourceCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.legacy = Path(root.name)
        for path in sql._MIGRATIONS_DIR.glob("*.sql"):
            if path.name[:3] <= "035":
                (self.legacy/path.name).write_bytes(path.read_bytes())
        self.result = {"summary":"旧研究"}
        with patch.object(sql,"_MIGRATIONS_DIR",self.legacy):
            super().setUp()
            gateway = DataGateway(self.reg)
            for cid in ("baostock","sina_tencent"):
                self.change(cid,cid,scope={"rights":RIGHTS})
                Synthetic(self.reg,cid)
                ref = gateway.fetch(daily(connection_ids=(cid,))).provenance
                self.db.execute("INSERT INTO data_source_uses VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("local","chat","tool","mixed","calculation",cid,digest(ref),canonical(ref),
                     '["close"]',"mean.close",digest(self.result),self.reg._now_iso()))
            self.store.close()

    def read(self):
        ledger = DataGateway(self.reg).ledger
        return ledger.check("local","tool","mixed",("report",),session="chat",result=self.result)

    def test_upgrade_restart_restore_and_reauthorization(self):
        self.open_store()
        self.assertEqual(len(self.read()),2)
        self.assertEqual(tuple(self.db.execute("SELECT version,member_count FROM data_source_use_sets").fetchone()),(1,2))
        self.assertFalse(self.db.execute("SELECT * FROM data_source_first_seen").fetchall())
        [backup] = self.path.parent.glob(self.path.name+".before-*")
        self.store.close()
        self.open_store()
        self.assertEqual(len(self.read()),2)
        with self.assertRaises(Invalid),self.store.transaction():
            self.db.execute("DELETE FROM data_source_uses WHERE connection_id='baostock'")
            self.read()
        self.change("baostock","disable",enabled=False)
        with self.assertRaises(Invalid):
            self.read()
        self.store.close()
        with patch.object(sql,"_MIGRATIONS_DIR",self.legacy):
            with self.assertRaises(sql.StorageUnavailable):
                sql.SqliteBusinessStore(self.path)
            restored = self.path.with_name("restored.sqlite")
            restored.write_bytes(backup.read_bytes())
            old = sql.SqliteBusinessStore(restored)
            self.addCleanup(old.close)
            db = old._connect()
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0],"ok")
            self.assertEqual(len(db.execute("SELECT * FROM data_source_uses").fetchall()),2)
            self.assertFalse(db.execute("SELECT * FROM schema_migrations WHERE version LIKE '036%'").fetchall())

    def test_failure_rolls_back_ddl_and_registration_before_retry(self):
        def fail(repositories):
            repositories._connect().execute("DELETE FROM data_source_uses")
            raise RuntimeError("interrupted")
        with patch("huohuo.data_plane.dependencies.snapshot_previous",fail), self.assertRaises(RuntimeError):
            self.open_store()
        with patch.object(sql,"_MIGRATIONS_DIR",self.legacy):
            self.open_store()
            self.assertFalse(self.db.execute(
                "SELECT 1 FROM sqlite_master WHERE name='data_source_use_sets'").fetchall())
            self.assertEqual(len(self.db.execute("SELECT * FROM data_source_uses").fetchall()),2)
            self.store.close()
        self.open_store()
        self.assertEqual(len(self.read()),2)
