"""回测和行情读取共用的自然年边界与分钟周期。"""
from datetime import date, timedelta

MAX_YEARS = 7
# 七年最多跨两个闰日。天数只用作计划输入和资源上界，实际窗口按日期核对。
MAX_LOOKBACK_DAYS = MAX_YEARS * 365 + 2
MAX_DAILY_ROWS = MAX_LOOKBACK_DAYS + 1
QFQ_PERIODS = {"5m": "5", "15m": "15", "30m": "30", "60m": "60"}
MINUTE_PERIODS = {"1m": "1", **QFQ_PERIODS}
QFQ_FROM = "2020-01-02"
RECENT_DAYS = 45


def earliest_start(end: date) -> date:
    """结束日往前七周年。闰日对应非闰年的 2 月 28 日。"""
    if end.year <= MAX_YEARS:
        return date.min
    if end.month == 2 and end.day == 29:
        return end.replace(year=end.year - MAX_YEARS, day=28)
    return end.replace(year=end.year - MAX_YEARS)


def planned_start(end: date, days: int) -> date:
    return max(earliest_start(end), end - timedelta(days=days))


def minute_adjustment(timeframe: str, age_days: int) -> str:
    return "qfq" if timeframe in QFQ_PERIODS and age_days > RECENT_DAYS else "none"
