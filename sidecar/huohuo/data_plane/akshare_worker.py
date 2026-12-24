# -*- coding: utf-8 -*-
"""AKShare 白名单 worker：只在隔离子进程中运行，仅暴露只读接口。

- ``function`` 必须在 ``ALLOWED_AKSHARE_FUNCTIONS`` 中，``kwargs`` 必须为 dict；
- 第三方库延迟导入：只有隔离子进程里才会真正 ``import akshare``；
- 输出一律经 ``records_from_frame(..., latest_first=False)`` 转为 JSON 安全列表；
- 异常只向 stderr 输出简短原因，由父进程统一脱敏。
"""

from __future__ import annotations

import json
import sys
from typing import Any

from ..research_entities.toolbox.context import _scoped_no_proxy, records_from_frame
from .disclosures import FUNCTION as DISCLOSURES
from .research_readers import READERS

MAX_INPUT_BYTES = 16384

ALLOWED_AKSHARE_FUNCTIONS = frozenset(
    {
        *READERS,
        "stock_zh_a_daily",
        "stock_zh_a_hist",
        "fund_etf_hist_sina",
        "index_zh_a_hist",
        "stock_zh_a_spot_em",
        "stock_financial_abstract",
        "stock_zh_a_disclosure_report_cninfo",
        "stock_profile_cninfo",
        "stock_info_global_em",
        "stock_info_global_cls",
    }
)


def execute_request(payload: dict[str, Any], *, akshare_module: Any | None = None) -> dict[str, Any]:
    """校验白名单后调用只读接口；``akshare_module`` 仅供零网络单测注入。"""

    if not isinstance(payload, dict):
        raise ValueError("未授权或非法的 akshare 接口调用")
    function = payload.get("function")
    kwargs = payload.get("kwargs")
    if not isinstance(function, str) or function not in ALLOWED_AKSHARE_FUNCTIONS:
        raise ValueError("未授权或非法的 akshare 接口调用")
    if not isinstance(kwargs, dict):
        raise ValueError("未授权或非法的 akshare 接口调用")
    if function == DISCLOSURES and akshare_module is None:
        # The DataFrame-only wrapper discards the page count and raises on
        # legitimate zero-row windows. Validate the source pages in isolation.
        from .cninfo_pages import fetch_disclosures
        return {"records": fetch_disclosures(**kwargs)}
    module = akshare_module
    if module is None:
        import akshare as module  # 延迟导入：只有隔离子进程才加载第三方库
    method = getattr(module, function, None)
    if not callable(method):
        raise ValueError("未授权或非法的 akshare 接口调用")
    with _scoped_no_proxy():
        records = records_from_frame(method(**kwargs), latest_first=False)
    return {"records": records}


def main() -> None:
    try:
        raw = sys.stdin.read(MAX_INPUT_BYTES + 1)
        if len(raw.encode("utf-8")) > MAX_INPUT_BYTES:
            raise ValueError(f"请求超过 {MAX_INPUT_BYTES} 字节输入上限")
        payload = json.loads(raw)
        result = execute_request(payload)
        sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except Exception as exc:  # noqa: BLE001 - 子进程边界：简短原因进 stderr，父进程统一脱敏
        sys.stderr.write(f"akshare_worker 执行失败: {type(exc).__name__}: {str(exc)[:200]}")
        sys.exit(1)


if __name__ == "__main__":
    main()
