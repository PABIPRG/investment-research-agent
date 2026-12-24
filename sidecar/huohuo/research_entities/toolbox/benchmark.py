# -*- coding: utf-8 -*-
"""A 股板块到代表性市场基准指数的确定性映射。"""

from __future__ import annotations


def candidate_benchmarks(code: str) -> list[tuple[str, str]]:
    """按 6 位 A 股代码前缀返回候选基准列表 ``[(sina_dotted_code, name), ...]``。

    返回的 ``benchmark_code`` 去掉 ``.`` 后与 ``mappings.INDEX_DEFS`` 中的新浪代码一致
    （如 ``sh.000300`` → ``sh000300``）。
    """

    normalized = str(code or "").strip()
    if len(normalized) != 6 or not normalized.isdigit():
        return []
    if normalized.startswith(("688", "689")):
        return [
            ("sh.000688", "科创50"),
            ("sh.000300", "沪深300"),
            ("sh.000985", "中证全指"),
        ]
    if normalized.startswith(("300", "301")):
        return [
            ("sz.399006", "创业板指"),
            ("sh.000300", "沪深300"),
            ("sh.000985", "中证全指"),
        ]
    if normalized.startswith(("4", "8", "92")):
        return [
            ("bj.899050", "北证50"),
            ("sh.000985", "中证全指"),
        ]
    if normalized.startswith(("600", "601", "603", "605", "000", "001", "002", "003")):
        return [
            ("sh.000300", "沪深300"),
            ("sh.000905", "中证500"),
            ("sh.000985", "中证全指"),
        ]
    return [
        ("sh.000300", "沪深300"),
        ("sh.000985", "中证全指"),
    ]
