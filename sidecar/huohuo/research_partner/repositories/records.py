"""跨存储后端的只读投影。保留列顺序，重复列名取第一个值。"""
from __future__ import annotations

from dataclasses import dataclass
from collections.abc import Iterator


Value = str | bytes | int | float | None


@dataclass(frozen=True, slots=True)
class Record:
    """支持按别名、位置和切片读取。离开事务、释放连接后仍可使用。"""

    _names: tuple[str, ...]
    _values: tuple[Value, ...]

    def keys(self) -> tuple[str, ...]:
        return self._names

    def __getitem__(self, key: str | int | slice):
        if isinstance(key, str):
            try:
                key = self._names.index(key)
            except ValueError:
                raise IndexError("No item with that key") from None
        return self._values[key]

    def __iter__(self) -> Iterator[Value]:
        return iter(self._values)

    def __len__(self) -> int:
        return len(self._values)
