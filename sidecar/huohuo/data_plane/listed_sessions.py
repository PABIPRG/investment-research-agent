"""Scheduled BSE / HKEX sessions for descriptive research. No inferred years.

Sources: BSE notices 200024437, 200027428 and SEHK circulars CT/063/2024,
CT/075/2025, CT/077/2026. Ad hoc closures and missing quotes leave a gap.
"""
from datetime import date, datetime, time, timedelta

ZONES = {"HKEX": "Asia/Hong_Kong", "BSE": "Asia/Shanghai"}
_CLOSED = {
    "BSE": {
        2025: "0101 0128 0129 0130 0131 0203 0204 0404 0501 0502 0505 0602 1001 1002 1003 1006 1007 1008",
        2026: "0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007",
    },
    "HKEX": {
        2025: "0101 0129 0130 0131 0404 0418 0421 0501 0505 0701 1001 1007 1029 1225 1226",
        2026: "0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225",
        2027: "0101 0208 0209 0326 0329 0405 0513 0609 0701 0916 1001 1008 1227",
    },
}
_HALF = {"2025-01-28", "2026-02-16", "2027-02-05",
         *(f"{year}-12-{day}" for year in _CLOSED["HKEX"] for day in (24, 31))}


def trading_day(market: str, day: date) -> bool | None:
    closures = _CLOSED[market].get(day.year)
    if closures is None:
        return None
    return day.weekday() < 5 and day.strftime("%m%d") not in closures.split()


def expected(market, start, end):
    days = []
    for i in range((end - start).days + 1):
        day = start + timedelta(days=i)
        opened = trading_day(market, day)
        if opened is None:
            return None
        if opened:
            days.append(day.isoformat())
    return days


def closed_bar(market: str, day: date, now: datetime, stamp: datetime, agrees: bool) -> bool:
    """A local clock passing the close does not certify a delayed last trade."""
    if trading_day(market, day) is not True or day > now.date():
        return False
    if stamp.date() < day or stamp > now:
        return False
    if stamp.date() > day:
        return True
    if market == "HKEX":
        hour = 12 if day.isoformat() in _HALF else 16
        final_trade = time(hour, 8)
        # Wait through the end of the random close and a 15 minute publication buffer.
        ready = time(hour, 25)
    else:
        final_trade, ready = time(15), time(15, 15)
    return (now.date() > day or now.time() >= ready) and stamp.time() >= final_trade and agrees
