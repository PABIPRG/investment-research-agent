# -*- coding: utf-8 -*-
"""进程级隔离执行器：第三方库只在白名单 worker 子进程中运行。

- 子进程环境固定为 UTF-8，PYTHONPATH 指向 sidecar 源码树；
- 超时强杀、输出上限、非零退出与非法 JSON 一律转为结构化错误；
- 错误详情先按调用方提供的秘密列表脱敏，绝不把明文凭据带出子进程。
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Iterable

from ..contracts import Invalid
from ..market.process import utf8_process_env
from .config import redact_message
from .contracts import ProviderUnavailableError


def run_isolated_module(
    module_name: str,
    payload: dict[str, Any],
    *,
    timeout: float = 15.0,
    max_output_bytes: int = 2_000_000,
    secrets: Iterable[str] = (),
) -> Any:
    """在隔离子进程中运行 ``python -m module_name`` 并返回其 JSON 输出。

    超时（``subprocess.TimeoutExpired``）、非零退出、输出超过 ``max_output_bytes``
    或输出不是合法 JSON 时，抛出脱敏后的 ``ProviderUnavailableError``。
    """

    if not isinstance(module_name, str) or not module_name.strip():
        raise Invalid("隔离子进程模块名必须是非空字符串")
    env = utf8_process_env(PYTHONPATH=str(Path(__file__).resolve().parents[2]))
    try:
        result = subprocess.run(
            [sys.executable, "-m", module_name],
            input=json.dumps(payload, ensure_ascii=False),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="strict",
            timeout=timeout,
            env=env,
        )
    except subprocess.TimeoutExpired:
        # subprocess.run 已强杀子进程；这里只负责结构化错误。
        raise ProviderUnavailableError(
            f"隔离子进程执行超时（>{timeout:.1f}s）",
            code="SUBPROCESS_TIMEOUT",
            retryable=True,
        ) from None
    except UnicodeDecodeError:
        message = redact_message(
            f"隔离子进程 {module_name} 输出包含非法 UTF-8 字节",
            secrets,
        )
        raise ProviderUnavailableError(message, code="SUBPROCESS_BAD_OUTPUT", retryable=True) from None
    if result.returncode != 0:
        detail = (result.stderr or "").strip()
        message = redact_message(
            f"隔离子进程 {module_name} 执行失败（exit {result.returncode}）: {detail}",
            secrets,
        )
        raise ProviderUnavailableError(message, code="SUBPROCESS_FAILED", retryable=True)
    output = result.stdout or ""
    if len(output.encode("utf-8")) > max_output_bytes:
        message = redact_message(
            f"隔离子进程 {module_name} 输出超过 {max_output_bytes} 字节上限",
            secrets,
        )
        raise ProviderUnavailableError(message, code="SUBPROCESS_OUTPUT_TOO_LARGE", retryable=True)
    try:
        return json.loads(output)
    except (json.JSONDecodeError, TypeError):
        message = redact_message(
            f"隔离子进程 {module_name} 输出不是合法 JSON",
            secrets,
        )
        raise ProviderUnavailableError(message, code="SUBPROCESS_BAD_OUTPUT", retryable=True) from None