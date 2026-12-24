"""仅供旧库构造、故障注入和独立核对，生产代码不提供原始连接入口。"""
from contextlib import contextmanager

from huohuo.research_partner.adapters.sqlite import SQLiteRepositories


@contextmanager
def raw_connection(ledger, write=False):
    with ledger.session(write=write):
        store = ledger.core_store or ledger._storage
        yield store._connect()


def repositories_for(db):
    """只建了部分历史表的迁移用例由测试控制底层事务。"""
    return SQLiteRepositories(lambda: db, lambda: db.in_transaction)
