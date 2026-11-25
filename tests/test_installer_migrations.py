import shutil
import sqlite3
import tempfile
import unittest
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
                finally:
                    for value in connections:
                        value.close()
                with connect(database) as db:
                    self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='installer_append_fixture'").fetchone())
                    self.assertIsNone(db.execute("SELECT version FROM schema_migrations WHERE version='023_installer_fixture'").fetchone())
                self.assertEqual('queued', repo.get('owner', item['execution_id'])['status'])
                sqlite_store.SqliteBusinessStore(database).close()
                sqlite_store.SqliteBusinessStore(database).close()
                with connect(database) as db:
                    self.assertEqual([(42,)], db.execute('SELECT value FROM installer_append_fixture').fetchall())
                    self.assertEqual(1, db.execute("SELECT count(*) FROM schema_migrations WHERE version='023_installer_fixture'").fetchone()[0])
            # An old program cannot silently reopen the new schema or restore its prior backup.
            with self.assertRaises(StorageUnavailable):
                sqlite_store.SqliteBusinessStore(database)
            with connect(database) as db:
                self.assertEqual([(42,)], db.execute('SELECT value FROM installer_append_fixture').fetchall())


if __name__ == '__main__':
    unittest.main()
