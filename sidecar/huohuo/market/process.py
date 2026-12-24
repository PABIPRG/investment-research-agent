"""UTF-8 process settings shared by Windows and POSIX market helpers."""
from __future__ import annotations

import os


def utf8_process_env(**values: str) -> dict[str, str]:
    return {
        **os.environ,
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONIOENCODING": "utf-8:strict",
        "PYTHONUTF8": "1",
        **values,
    }
