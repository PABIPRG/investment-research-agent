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
        # 仅用于当前计算及连续性核对，受管任务只留存摘要。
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
    if response.get("expected_sessions"):
        _verify_sessions(records,response["expected_sessions"],timeframe)
        proof.update(frequency=timeframe,complete_through=last_day.isoformat(),
                     gaps={"status":"complete"},price_type="exchange_ohlcv",currency="CNY",
                     data_contract_version="composable-ohlcv-v1",normalization_version="cn-bars-v1",
                     source_symbol=response.get("source_symbol",code),data_mode=response.get("data_mode"),
                     volume_unit=response.get("volume_unit","unknown"))
    proof["boundary_gaps_days"] = {"start": start_gap, "end": end_gap}
    return records, proof


def intraday_response(history, code, start, end, timeframe):
    """One price basis for the whole interval, including a scheduled replay."""
    from datetime import timedelta
    from ..data_plane import DataRequest, DataPlaneError, ProviderUnavailableError
    from ..market.contracts import security_code
    security_code(code)
    gateway = history.gateway
    cutoff = gateway._completed_cutoff()
    recent = (date.fromisoformat(cutoff)-timedelta(days=45)).isoformat()
    basis = "qfq" if timeframe == "30m" and start < recent else "none"
    run = gateway.current
    if run and run.approved:
        need = next((n for n in run.approved.target.needs if n["capability"]=="intraday_ohlcv"),None)
        if not need:
            raise ToolUnavailable("请先核对分钟行情来源")
        basis = need["adjustment"]
    if basis == "qfq" and (timeframe != "30m" or start < "2020-01-02"):
        raise ToolUnavailable("所选范围没有已核实的 30 分钟前复权行情")
    if timeframe == "30m" and basis == "none" and start < recent:
        raise ToolUnavailable("当前约定为近期未复权行情，不能拼接更早的前复权行情")
    days = history._sessions(start,end)
    if not days or days[-1] > cutoff:
        raise ToolUnavailable("所选交易日尚未收盘")
    req = DataRequest("intraday_ohlcv",code,principal=history.principal,adjustment=basis,
                      start_date=start,end_date=end,expected_sessions=tuple(days),strict_window=True,
                      params={"timeframe":timeframe},actions=("query","local","compute","backtest"))
    try:
        res = gateway.fetch(req)
    except (DataPlaneError,ProviderUnavailableError) as exc:
        raise ToolUnavailable("分钟行情不可用，请核对资料源、复权口径和区间") from exc
    return {"records":res.records,"source":res.source_endpoint,"provider":res.provider_id,
            "expected_sessions":days,"adjustment":res.adjustment,"calendar_status":"verified",
            "volume_unit":res.volume_unit,"source_symbol":code,"data_mode":"real"}


def _verify_sessions(records, days, timeframe):
    if timeframe == "1d":
        valid = [row["timestamp"] for row in records] == list(days)
    else:
        from zoneinfo import ZoneInfo
        step = int(MINUTE_PERIODS[timeframe])
        expected = [(day,hour*60+minute+offset) for day in days
                    for hour,minute in ((9,30),(13,0)) for offset in range(step,121,step)]
        observed = []
        for row in records:
            stamp = datetime.fromisoformat(row["timestamp"]).astimezone(ZoneInfo("Asia/Shanghai"))
            if stamp.second or stamp.microsecond:
                raise ToolUnavailable("分钟行情包含不完整的区间")
            observed.append((stamp.date().isoformat(),stamp.hour*60+stamp.minute))
        valid = observed == expected
    if not valid:
        raise ToolUnavailable("行情未完整覆盖交易日或盘中时段，请核对数据源与日期范围")
