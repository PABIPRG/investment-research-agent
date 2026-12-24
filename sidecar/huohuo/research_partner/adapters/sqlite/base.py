"""SQLite 私有执行细节。仓储只持有连接获取函数，不跨线程保存连接或游标。"""
from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator, Sequence
from contextlib import closing, contextmanager
import sqlite3

from ...errors import Conflict, InvalidRequest, StorageCorruption, StorageUnavailable
from ...repositories.records import Record, Value


@contextmanager
def storage_errors():
    """保持已知的约束冲突语义，其他驱动故障不当成空结果。"""
    try:
        yield
    except sqlite3.IntegrityError as exc:
        message = str(exc).lower()
        if "unique" in message or "primary key" in message:
            raise Conflict("业务对象已存在或幂等键冲突") from exc
        if "foreign key" in message:
            raise InvalidRequest("引用对象不存在") from exc
        raise InvalidRequest("业务库约束不满足") from exc
    except sqlite3.Error as exc:
        # 扩展错误码的低八位是主错误码。锁竞争与库文件损坏的恢复方式不同。
        if (getattr(exc, "sqlite_errorcode", 0) & 255) in {
            sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB, sqlite3.SQLITE_FORMAT,
        }:
            raise StorageCorruption("业务库文件损坏或格式无效") from exc
        raise StorageUnavailable("业务库操作失败") from exc


class SQLiteQueries:
    """参数始终绑定。连接、提交和回滚归所属的业务存储统一管理。"""

    def __init__(self, connect: Callable[[], sqlite3.Connection]) -> None:
        self._connect = connect

    def _one(self, sql: str, params: Sequence[Value] = ()) -> Record | None:
        with closing(self._rows(sql, params)) as rows:
            return next(rows, None)

    def _all(self, sql: str, params: Sequence[Value] = ()) -> list[Record]:
        return list(self._rows(sql, params))

    def _rows(self, sql: str, params: Sequence[Value] = ()) -> Iterator[Record]:
        with storage_errors():
            cursor = self._connect().execute(sql, params)
            try:
                # 每次查询只创建一次列名元组，长序列按需迭代，不带出驱动行对象。
                cursor.row_factory = None
                names = tuple(column[0] for column in cursor.description)
                for values in cursor:
                    yield Record(names, values)
            finally:
                cursor.close()

    def _writer(self) -> sqlite3.Connection:
        connection = self._connect()
        if not connection.in_transaction:
            raise StorageUnavailable("写入需要业务事务")
        return connection

    def _write(self, sql: str, params: Sequence[Value] = ()) -> int:
        with storage_errors():
            return self._writer().execute(sql, params).rowcount

    def _insert(self, sql: str, params: Sequence[Value]) -> int:
        with storage_errors():
            return self._writer().execute(sql, params).lastrowid

    def _many(self, sql: str, rows: Iterable[Sequence[Value]]) -> int:
        with storage_errors():
            return self._writer().executemany(sql, rows).rowcount
