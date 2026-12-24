"""SQLite 时间与结构化字段的读取约定。"""
from datetime import datetime
import json
from typing import Any

from ...errors import StorageCorruption


def _parse(value: str | None) -> datetime | None:
    if value is None:
        return None
    try:
        return datetime.fromisoformat(value)
    except (ValueError, TypeError) as exc:
        raise StorageCorruption("业务库时间字段损坏") from exc


def _loads(raw: str | None, default: Any) -> Any:
    if raw is None:
        return default
    try:
        return json.loads(raw)
    except (ValueError, TypeError) as exc:
        raise StorageCorruption("业务库 JSON 字段损坏") from exc
