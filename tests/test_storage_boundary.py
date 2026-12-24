"""No driver, SQL text or low-level connections outside the business storage adapter."""
import ast
import inspect
from pathlib import Path
import re
from typing import get_type_hints
import unittest

from huohuo.research_partner.adapters.sqlite import SQLiteRepositories
from huohuo.research_partner.repositories import Repositories

PROJECT = Path(__file__).resolve().parents[1]
ROOT = PROJECT / "sidecar" / "huohuo"
ADAPTER = ROOT / "research_partner" / "adapters"
DRIVERS = {"sqlite3", "aiosqlite", "apsw", "psycopg", "psycopg2", "sqlalchemy"}
BUSINESS_EXECUTE = {
    "research_entities/tool_bridge.py": "executor",
    "research_entities/toolbox/executor.py": "self",
    "industry_chain/service.py": "self",
}
DRIVER_ACCESS = {
    "_connect", "_tx_depth", "cursor", "executemany", "executescript",
    "fetchone", "fetchall", "fetchmany", "lastrowid", "rowcount",
}
SQL = re.compile(
    r"^\s*(?:(?:--[^\n]*\n|/\*.*?\*/)\s*)*"
    r"(?:SELECT\s+(?:.+?\s+FROM\b|\d+\b|COUNT\(|EXISTS\s*\()|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|DELETE\s+FROM\b|"
    r"UPDATE\s+\S+\s+SET\b|(?:DROP|ALTER|CREATE)\s+(?:TEMP\s+)?(?:TABLE|TRIGGER|INDEX)\b|"
    r"PRAGMA\s+|BEGIN\s+IMMEDIATE\b|REPLACE\s+INTO\b|WITH\s+\w+\s+AS\s*\()",
    re.I | re.S,
)


def forbidden_module(name):
    parts = name.split(".")
    return parts[0] in DRIVERS or any(part in {"sqlite_store", "sqlite", "SqliteBusinessStore", "SQLiteRepositories"}
                                     for part in parts)


def violations(text, path=""):
    tree = ast.parse(text)
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            modules = [alias.name for alias in node.names]
            if isinstance(node, ast.ImportFrom):
                modules.append(node.module or "")
            if any(forbidden_module(m) for m in modules):
                yield node.lineno, "driver"
        if isinstance(node, ast.Attribute):
            if node.attr in DRIVER_ACCESS:
                yield node.lineno, node.attr
            if node.attr == "execute" and (
                not isinstance(node.value, ast.Name)
                or node.value.id != BUSINESS_EXECUTE.get(path)
            ):
                yield node.lineno, "execute"
            if node.attr in {"_one", "_rows", "_all", "_write", "_insert", "_many", "_writer"} and (
                isinstance(node.value, ast.Attribute) or isinstance(node.value, ast.Name)
                and node.value.id not in {"self", "security_search"}
            ):
                yield node.lineno, "private query"
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if name == "connection":
                yield node.lineno, "raw connection"
            if name in {"__import__", "import_module"} and node.args:
                module = getattr(node.args[0], "value", None)
                if isinstance(module, str) and forbidden_module(module):
                    yield node.lineno, "driver"
            if name == "getattr" and len(node.args) >= 2:
                if getattr(node.args[1], "value", None) in DRIVER_ACCESS | {"execute", "connection"}:
                    yield node.lineno, "driver access"
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and SQL.match(node.value):
            yield node.lineno, "SQL"


class StorageBoundaryTests(unittest.TestCase):
    def test_only_adapter_owns_sql(self):
        bad = {}
        for path in sorted(ROOT.rglob("*.py")):
            if path.is_relative_to(ADAPTER):
                continue
            failures = sorted(set(violations(path.read_text(encoding="utf-8"), path.relative_to(ROOT).as_posix())))
            if failures:
                bad[str(path.relative_to(ROOT))] = failures[:3]
        self.assertFalse(bad, f"{len(bad)} files bypass the storage port: {bad}")

    def test_guard_distinguishes_storage_from_business_tools(self):
        for bad in (
            "import sqlite3 as db", "from sqlite3 import connect as open_db",
            "repo.connection()", "db = store._connect", "self.store._connect().execute(sql)",
            "sql = 'select * from facts'", "q = f'DELETE FROM {table} WHERE id=?'",
            "db.executemany(query, rows)", "cursor.fetchall()",
            "self.execute(sql)", "executor.execute(query)", "db.cursor()",
            "from .research_partner.adapters.sqlite import Sources", "__import__('sqlite3')",
            "importlib.import_module('apsw')", "getattr(store, '_connect')()",
            "store.repositories.sources._one(q)", "q = '/* check */ SELECT 1'",
        ):
            with self.subTest(bad=bad):
                self.assertTrue(list(violations(bad)))
        for path, receiver in BUSINESS_EXECUTE.items():
            self.assertFalse(list(violations(f"{receiver}.execute(request)", path)))

    def test_host_has_no_parallel_driver_outside_offline_storage_adapters(self):
        drivers = re.compile(
            r"""['"](node:sqlite|sqlite3|better-sqlite3|@libsql/client|pg|mysql2)['"]|"""
            r"\b(sqlite3\.connect|DatabaseSync|aiosqlite\.connect)\b"
        )
        offline = {"distribution/storage/sqlite-profile.ts", "distribution/storage/sqlite-backup.ts"}
        bad = []
        for source in ("product", "distribution", "runtime", "packages"):
            for path in (PROJECT / source).rglob("*"):
                if path.suffix not in {".ts", ".tsx", ".mjs", ".js", ".cjs"} or "node_modules" in path.parts:
                    continue
                name = path.relative_to(PROJECT).as_posix()
                if name not in offline and drivers.search(path.read_text(encoding="utf-8")):
                    bad.append(name)
        self.assertFalse(bad, f"host bypasses offline adapter: {bad}")

    def test_repository_method_names_signatures_and_results_match_their_ports(self):
        repos = SQLiteRepositories(lambda: self.fail("inspection opened a connection"), lambda: False)

        def methods(cls):
            return {k for k, v in vars(cls).items() if not k.startswith("_") and inspect.isfunction(v)}

        def parameters(fn):
            return [(v.name, v.kind, v.default) for v in inspect.signature(fn).parameters.values()]

        for name, prop in vars(Repositories).items():
            if not isinstance(prop, property) or name == "in_write_transaction":
                continue
            port = get_type_hints(prop.fget)["return"]
            implementation = type(getattr(repos, name))
            self.assertEqual(methods(port), methods(implementation), name)
            for key in methods(port):
                with self.subTest(repository=name, method=key):
                    expected, actual = getattr(port, key), getattr(implementation, key)
                    self.assertEqual(parameters(actual), parameters(expected))
                    self.assertEqual(get_type_hints(actual)["return"], get_type_hints(expected)["return"])
                    if len(parameters(actual)) > 7:
                        self.assertTrue(all(p[1] == inspect.Parameter.KEYWORD_ONLY
                                            for p in parameters(actual)[1:]))
