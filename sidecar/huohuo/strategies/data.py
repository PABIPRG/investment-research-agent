"""策略行情准入：日线复用现有前复权来源，盘中 K 线只在来源确实覆盖时进入计算。"""
from __future__ import annotations

from datetime import date, datetime, timezone

from ..execution import digest
from ..research_entities.toolbox.context import ToolUnavailable
from .composable import normalize_bars


MINUTE_PERIODS = {"1m": "1", "5m": "5", "15m": "15", "30m": "30", "60m": "60"}
# A 股春节等连续休市可跨 10 个自然日；大于该边界说明来源截断了请求窗口，
# 而不是正常休市。个股长期停牌同样不能静默当作全窗口可交易证券。
MAX_BOUNDARY_GAP_DAYS = 14


def _proof(records, code, timeframe, source, adjustment, start, end, clock):
    return {
        "code": code,
        "timeframe": timeframe,
        "source": str(source or "unknown")[:160],
        "adjustment": adjustment,
        "fetched_at": datetime.fromtimestamp(clock(), timezone.utc).isoformat(),
        "requested_window": [start, end],
        "actual_window": [records[0]["timestamp"], records[-1]["timestamp"]],
        "bars": len(records),
        "sha256": digest(records),
        # 完整记录只随 run evidence 保存，不进入面向模型的摘要。
        "records": records,
    }


def load_strategy_bars(provider, code, start, end, timeframe, clock, *, require_boundaries=True):
    """返回统一 OHLCV 及可回查证据；任何来源异常都向上失败，不补造 K 线。"""
    if timeframe == "1d":
        response = provider(code, start, end)
    else:
        if not hasattr(provider, "intraday"):
            raise ToolUnavailable(f"当前行情提供方未接入 {timeframe} K 线，未计算策略结果")
        response = provider.intraday(code, start, end, timeframe)
    if not isinstance(response, dict) or not isinstance(response.get("records"), list):
        raise ToolUnavailable("策略行情返回格式无效")
    try:
        records = normalize_bars(response["records"], timeframe, start, end)
    except (TypeError, ValueError):
        raise ToolUnavailable(f"{code} 的 {timeframe} K 线存在时间戳、重复冲突或 OHLCV 非法，未计算收益") from None
    if not records:
        raise ToolUnavailable(f"{code} 在请求期间没有有效 {timeframe} K 线")
    first_day, last_day = date.fromisoformat(records[0]["timestamp"][:10]), date.fromisoformat(records[-1]["timestamp"][:10])
    start_gap = (first_day - date.fromisoformat(start)).days
    end_gap = (date.fromisoformat(end) - last_day).days
    if require_boundaries and (start_gap > MAX_BOUNDARY_GAP_DAYS or end_gap > MAX_BOUNDARY_GAP_DAYS):
        raise ToolUnavailable(
            f"{code} 的 {timeframe} 来源只覆盖 {records[0]['timestamp'][:10]} 至 "
            f"{records[-1]['timestamp'][:10]}，未覆盖请求的 {start} 至 {end}；"
            "未截断窗口或补造 K 线"
        )
    proof = _proof(
        records, code, timeframe, response.get("source"), response.get("adjustment"),
        start, end, clock,
    )
    proof["boundary_gaps_days"] = {"start": start_gap, "end": end_gap}
    return records, proof
