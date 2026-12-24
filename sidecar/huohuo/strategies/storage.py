"""策略文档接口。独立修改持有写锁，组合操作与外部业务事务共同提交。"""
import json

from ..contracts import canonical
from ..execution import digest


class Documents:
    def __init__(self, store, principal):
        self.store = store
        self.principal = principal
        self._documents = store.repositories.strategies

    def all(self, collection):
        return {row["id"]: json.loads(row["document"])
                for row in self._documents.entries(self.principal, collection)}

    def get(self, collection, key, default=None):
        row = self._documents.document(self.principal, collection, key)
        return json.loads(row["document"]) if row else default

    def _save(self, collection, key, value):
        self._documents.save_document(self.principal, collection, key, canonical(value))
        return value

    def set(self, collection, key, value):
        with self.store.transaction():
            return self._save(collection, key, value)

    def update(self, collection, key, **fields):
        return self.mutate(collection, key, lambda current: {**(current or {}), **fields})

    def mutate(self, collection, key, transform, default=None):
        with self.store.transaction():
            current = self.get(collection, key, default)
            return self._save(collection, key, transform(current))

    def delete(self, collection, key):
        with self.store.transaction():
            self._documents.delete_document(self.principal, collection, key)

    def version(self):
        return digest([dict(row) for row in self._documents.snapshot(self.principal)])
