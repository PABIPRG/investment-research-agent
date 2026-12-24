"""业务存储的默认装配入口。"""
from pathlib import Path

from .sqlite_store import SqliteBusinessStore


def open_ledger(path: Path) -> SqliteBusinessStore:
    return SqliteBusinessStore(path, ledger_only=True)


__all__ = ["SqliteBusinessStore", "open_ledger"]
