"""执行台账的基础版本校验、初始化和本机恢复标记。"""
from pathlib import Path
import os
import sqlite3
import tempfile


def initialize_ledger(db: sqlite3.Connection) -> None:
    """在持有写锁时识别旧版本，不将未知数据库当成新实例。"""
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
    if "schema_info" in tables:
        if [r[0] for r in db.execute("SELECT version FROM schema_info")] != [1]:
            raise RuntimeError("unsupported database schema")
        required = {"schema_info", "executions", "attempts", "commands", "evidence", "events"}
        if not required.issubset(tables):
            raise RuntimeError("incomplete database schema")
    elif tables:
        raise RuntimeError("unversioned database is not an empty instance")
    else:
        schema = """
    CREATE TABLE IF NOT EXISTS executions (
      id TEXT PRIMARY KEY, principal TEXT NOT NULL, request_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, scope TEXT NOT NULL, question TEXT NOT NULL,
      status TEXT NOT NULL, revision INTEGER NOT NULL, fence INTEGER NOT NULL DEFAULT 0,
      current_attempt TEXT, result TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL,
      UNIQUE(principal, request_key));
    CREATE TABLE IF NOT EXISTS attempts (
      id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES executions(id),
      worker TEXT NOT NULL, fence INTEGER NOT NULL, token_hash TEXT NOT NULL,
      status TEXT NOT NULL, lease_until REAL NOT NULL, started_at REAL NOT NULL,
      runtime_receipt TEXT, result_hash TEXT, result_receipt TEXT);
    CREATE TABLE IF NOT EXISTS commands (
      principal TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY(principal,key));
    CREATE TABLE IF NOT EXISTS evidence (
      id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES attempts(id),
      document TEXT NOT NULL, created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, execution_id TEXT NOT NULL,
      kind TEXT NOT NULL, data TEXT NOT NULL, created_at REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS schema_info (version INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO schema_info VALUES (1);
        """
        # execute 保留当前事务；executescript 会提前提交，不能用于此初始化。
        for statement in schema.split(";"):
            if statement.strip():
                db.execute(statement)


def replace_stamp(path: Path, stamp: str) -> None:
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="ascii") as output:
        try:
            output.write(stamp)
            output.flush()
            os.fsync(output.fileno())
            output.close()
            os.replace(output.name, path)
        finally:
            output.close()
            if os.path.exists(output.name):
                os.unlink(output.name)
