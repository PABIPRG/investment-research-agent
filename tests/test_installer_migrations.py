import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from huohuo.execution import Repository
from huohuo.research_partner.adapters import sqlite_store
from huohuo.research_partner.errors import StorageUnavailable


class InstallerMigrationTests(unittest.TestCase):
    def test_core_owner_reconciles_failed_append_once_and_refuses_downgrade(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            database = root / 'business.sqlite3'
            repo = Repository(database)
            item = repo.create('owner', 'request', {'entity_id':'SEC:CN:A:002518','exchange':'SZSE','operation':'quote_snapshot'}, '保留原任务')
            original = sqlite_store._MIGRATIONS_DIR
            migrations = root / 'migrations'
            shutil.copytree(original, migrations)
            with patch.object(sqlite_store, '_MIGRATIONS_DIR', migrations):
                sqlite_store.SqliteBusinessStore(database).close()
                (migrations / '023_installer_fixture.sql').write_text('CREATE TABLE installer_append_fixture(value INTEGER); INSERT INTO installer_append_fixture VALUES(42);')
                connect = sqlite3.connect
                connections = []
                class Fault(sqlite3.Connection):
                    def execute(self, sql, *args):
                        if 'INSERT INTO installer_append_fixture' in sql:
                            raise sqlite3.OperationalError('controlled disk write failure')
                        return super().execute(sql, *args)
                def failed_connect(*args, **kwargs):
                    value = connect(*args, factory=Fault, **kwargs)
                    connections.append(value)
                    return value
                try:
                    with patch.object(sqlite_store.sqlite3, 'connect', failed_connect):
                        with self.assertRaises(StorageUnavailable):
                            sqlite_store.SqliteBusinessStore(database)
                    # A failed upgrade must not keep a handle to the database or its backup.
                    self.assertTrue(connections)
                    for handle in connections:
                        with self.assertRaises(sqlite3.ProgrammingError):
                            handle.execute('SELECT 1')
                finally:
                    for value in connections:
                        value.close()
                with closing(connect(database)) as db, db:
                    self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='installer_append_fixture'").fetchone())
                    self.assertIsNone(db.execute("SELECT version FROM schema_migrations WHERE version='023_installer_fixture'").fetchone())
                self.assertEqual('queued', repo.get('owner', item['execution_id'])['status'])
                sqlite_store.SqliteBusinessStore(database).close()
                sqlite_store.SqliteBusinessStore(database).close()
                with closing(connect(database)) as db, db:
                    self.assertEqual([(42,)], db.execute('SELECT value FROM installer_append_fixture').fetchall())
                    self.assertEqual(1, db.execute("SELECT count(*) FROM schema_migrations WHERE version='023_installer_fixture'").fetchone()[0])
            # An old program cannot silently reopen the new schema or restore its prior backup.
            with self.assertRaises(StorageUnavailable):
                sqlite_store.SqliteBusinessStore(database)
            with closing(connect(database)) as db, db:
                self.assertEqual([(42,)], db.execute('SELECT value FROM installer_append_fixture').fetchall())


class FutureMigrationBackupTests(unittest.TestCase):
    def test_each_future_upgrade_has_current_pre_migration_backup(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            database = root / 'business.sqlite3'
            migrations = root / 'migrations'
            shutil.copytree(sqlite_store._MIGRATIONS_DIR, migrations)
            with patch.object(sqlite_store, '_MIGRATIONS_DIR', migrations):
                sqlite_store.SqliteBusinessStore(database).close()
                (migrations / '900_fixture_a.sql').write_text('CREATE TABLE fixture_a(value INTEGER); INSERT INTO fixture_a VALUES(1);')
                sqlite_store.SqliteBusinessStore(database).close()
                with closing(sqlite3.connect(database)) as db, db:
                    db.execute('INSERT INTO fixture_a VALUES(2)')
                (migrations / '901_fixture_b.sql').write_text('CREATE TABLE fixture_b(value INTEGER);')
                sqlite_store.SqliteBusinessStore(database).close()
            candidates = list(root.glob('business.sqlite3.before-*'))
            latest = []
            for path in candidates:
                with closing(sqlite3.connect(path)) as db, db:
                    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                    if 'fixture_a' in tables and 'fixture_b' not in tables:
                        latest.append(db.execute('SELECT value FROM fixture_a ORDER BY value').fetchall())
            self.assertIn([(1,), (2,)], latest, '第二次升级必须保存当前数据，不能复用第一次升级前的备份')

class EarlyParentLifetimeTests(unittest.TestCase):
    def test_parent_eof_during_service_initialization_exits_child(self):
        import subprocess, sys
        with tempfile.TemporaryDirectory() as raw:
            config = Path(raw) / 'instance.json'
            config.write_text('{}')
            source = '''
import sys,time
from huohuo import server
class Held:
    def __init__(self,*args,**kwargs):
        print('initializing',flush=True)
        time.sleep(60)
server.Service=Held
sys.argv=['test','--config',sys.argv[1],'--parent-pipe']
server.main()
'''
            child = subprocess.Popen([sys.executable, '-c', source, str(config)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.assertEqual(child.stdout.readline().strip(), 'initializing')
                child.stdin.close()
                self.assertEqual(child.wait(timeout=4), 0)
            finally:
                if child.poll() is None:
                    child.kill(); child.wait()
                child.stdout.close(); child.stderr.close()

class BackupPublicationTests(unittest.TestCase):
    def test_retry_after_partial_migration_keeps_original_backup(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw); database = root / 'business.sqlite3'
            migrations = root / 'migrations'; migrations.mkdir()
            (migrations / '001_init.sql').write_text('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);')
            with patch.object(sqlite_store, '_MIGRATIONS_DIR', migrations):
                sqlite_store.SqliteBusinessStore(database).close()
                (migrations / '016_fixture.sql').write_text('CREATE TABLE first_hop(value); INSERT INTO first_hop VALUES(42);')
                second = migrations / '017_unified_strategy_work.sql'
                second.write_text('INSERT INTO missing_table VALUES(1);')
                store = sqlite_store.SqliteBusinessStore.__new__(sqlite_store.SqliteBusinessStore)
                try:
                    with self.assertRaises(StorageUnavailable):
                        store.__init__(database)
                finally:
                    store.close()
                original = database.with_suffix('.sqlite3.before-unified-strategy')
                original_bytes = original.read_bytes()
                second.write_text('CREATE TABLE second_hop(value);')
                sqlite_store.SqliteBusinessStore(database).close()
                self.assertEqual(original.read_bytes(), original_bytes, '重试不能覆盖最初升级前的完整备份')
                snapshots = []
                for path in root.glob('business.sqlite3.before-*'):
                    with closing(sqlite3.connect(path)) as db, db:
                        self.assertEqual(db.execute('PRAGMA quick_check').fetchone()[0], 'ok')
                        snapshots.append(bool(db.execute("SELECT name FROM sqlite_master WHERE name='first_hop'").fetchone()))
                self.assertIn(False, snapshots)
                self.assertIn(True, snapshots)

    def test_failed_backup_never_publishes_partial_snapshot(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw); database = root / 'business.sqlite3'
            migrations = root / 'migrations'
            shutil.copytree(sqlite_store._MIGRATIONS_DIR, migrations)
            with patch.object(sqlite_store, '_MIGRATIONS_DIR', migrations):
                sqlite_store.SqliteBusinessStore(database).close()
                (migrations / '900_fixture.sql').write_text('CREATE TABLE future_fixture(value);')
                connect = sqlite3.connect
                class Fault(sqlite3.Connection):
                    def backup(self, target, *args, **kwargs):
                        target.execute('CREATE TABLE partial_backup(value)')
                        raise sqlite3.OperationalError('controlled backup interruption')
                connections = []
                def failed(*args, **kwargs):
                    c = connect(*args, factory=Fault, **kwargs); connections.append(c); return c
                try:
                    with patch.object(sqlite_store.sqlite3, 'connect', failed):
                        with self.assertRaises(StorageUnavailable):
                            sqlite_store.SqliteBusinessStore(database)
                finally:
                    for c in connections: c.close()
                self.assertEqual(list(root.glob('business.sqlite3.before-*')), [])
                sqlite_store.SqliteBusinessStore(database).close()
                for backup in root.glob('business.sqlite3.before-*'):
                    with closing(connect(backup)) as db, db:
                        self.assertEqual(db.execute('PRAGMA quick_check').fetchone()[0], 'ok')
                        self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name IN ('partial_backup','future_fixture')").fetchone())


if __name__ == '__main__':
    unittest.main()
