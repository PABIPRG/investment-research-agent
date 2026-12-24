"""从已取得的财务摘要中按报告期选择完整指标，保留来源字段和单位。"""

from datetime import date
from hashlib import sha256
from itertools import pairwise
import json
import re


_DATE = re.compile(r"[0-9]{4}(?:[0-9]{4}|-[0-9]{2}-[0-9]{2})")
_QUARTERS = ("0331", "0630", "0930", "1231")
_DISCLOSURES = ("ann_date", "f_ann_date", "公告日期", "披露日期")
_DESCRIPTORS = (
    *_DISCLOSURES, "ts_code", "end_date", "update_flag", "report_type",
    "comp_type", "end_type", "unit", "currency", "单位", "币种", "选项", "指标",
)


def _encode(value) -> bytes:
    # 与研究证据的 canonical 保持一致，按 UTF-8 字节计量。
    try:
        return json.dumps(value, ensure_ascii=False, sort_keys=True,
                          separators=(",", ":"), allow_nan=False).encode()
    except (TypeError, ValueError) as exc:
        raise ValueError("财务记录包含无效的 JSON 值。") from exc


def _day(value) -> str | None:
    text = str(value)
    if not _DATE.fullmatch(text):
        return None
    try:
        date.fromisoformat(text)
    except ValueError:
        return None
    return text.replace("-", "")


def _present(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() not in ("", "-", "--", "nan", "n/a", "null")
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _disclosed(row, as_of, date_fields=_DISCLOSURES):
    if as_of:
        for key in date_fields:
            if _present(row.get(key)):
                day = _day(row[key])
                if not day:
                    raise ValueError("财务记录的披露日期无效，无法核对截至日。")
                if day > as_of:
                    return False
    return True


def period_window(available, periods, as_of, frequency, *, year_end="1231"):
    ends = (year_end,) if frequency == "annual" else _QUARTERS
    eligible = {day for day in available if day[4:] in ends and (not as_of or day <= as_of)}
    # 先按截至日确定已结束的季度或年度。缺席或尚未披露的期次也占窗口，
    # 不能把旧数据的最新一期当成请求的最新一期。
    if as_of:
        completed = [end for end in ends if end <= as_of[4:]]
        anchor = as_of[:4] + completed[-1] if completed else f"{int(as_of[:4])-1:04d}{ends[-1]}"
    else:
        anchor = max(eligible, default=None)
    found, missing = [], []
    if anchor:
        index = int(anchor[:4]) * len(ends) + ends.index(anchor[4:])
        for offset in range(periods):
            year, quarter = divmod(index - offset, len(ends))
            if year < 1:
                raise ValueError("报告期范围超出有效日期。")
            day = f"{year:04d}{ends[quarter]}"
            (found if day in eligible else missing).append(day)
    return found, missing


def _select(records, periods, as_of, frequency):
    keys = {key for row in records for key in row}
    columns = {key: _day(key) for key in keys if _DATE.fullmatch(key)}
    if "end_date" in keys:
        if columns:
            raise ValueError("财务摘要混用了逐期行和报告期列。")
        by_day = {}
        available = set()
        has_quarter = False
        for row in records:
            day = _day(row.get("end_date"))
            if not day:
                raise ValueError("逐期财务记录缺少有效的季末报告期。")
            if day[4:] not in _QUARTERS:
                continue  # 历史申报基准日不作为季度或年度报告期。
            has_quarter = True
            if _disclosed(row, as_of):
                by_day.setdefault(day, []).append(row)
                if any(_present(v) for k, v in row.items() if k not in _DESCRIPTORS):
                    available.add(day)
        if records and not has_quarter:
            raise ValueError("逐期财务记录缺少有效的季末报告期。")
        found, missing = period_window(available, periods, as_of, frequency)
        return [dict(row) for day in found for row in by_day[day]], found, missing

    if records and not any(day and day[4:] in _QUARTERS for day in columns.values()):
        raise ValueError("财务摘要缺少有效的季末报告期，不能用公告日代替。")
    visible = [row for row in records if _disclosed(row, as_of)]
    disclosures = [row for row in visible if row.get("指标") in _DISCLOSURES]
    metrics = [row for row in visible if row.get("指标") not in _DISCLOSURES]
    available = {
        day for key, day in columns.items()
        if day and any(_present(row.get(key)) for row in metrics)
        and all(_disclosed(row, as_of, (key,)) for row in disclosures)
    }
    found, missing = period_window(available, periods, as_of, frequency)
    if not found:
        return [], found, missing
    # 宽表按列判断期间覆盖，保留该期个别指标的原始空值。
    selected = sorted(
        (k for k in columns if columns[k] in found), key=lambda k: (columns[k], k), reverse=True
    )
    rows = []
    for row in visible:
        item = {k: v for k, v in row.items() if k not in columns}
        item.update((k, row[k]) for k in selected if k in row)
        rows.append(item)
    return rows, found, missing


def _page(rows, info, scope, cursor, max_bytes):
    # 每条记录预计一个逗号，页末无需逗号，补回一个字节。末页的游标为 null。
    def bounds(start, stop):
        return {"record_start": start + 1 if stop > start else None, "record_end": stop or None}

    def capacity(next_cursor, start):
        header = _encode({**info, **bounds(start, len(rows)), "records": [], "next_cursor": next_cursor})
        return min(max_bytes, 60_000) - len(header) + 1

    if capacity(None, 0) < 1:
        raise ValueError("财务摘要的报告期信息已超过分页字节上限。")
    sizes = [len(_encode(row)) + 1 for row in rows]
    remaining = sum(sizes)
    boundaries = [(0, None)]
    # 只接受当前输入和查询条件下重新算出的真实分页边界，不解析外部偏移量。
    while remaining > capacity(None, boundaries[-1][0]):
        end, used = boundaries[-1][0], 0
        page_limit = capacity("0" * 64, end)
        while end < len(rows) and used + sizes[end] <= page_limit:
            used += sizes[end]
            end += 1
        if not used:
            raise ValueError("单条财务记录超过分页字节上限，无法拆分，请缩小报告期范围。")
        remaining -= used
        token = sha256(_encode((scope, info["data_version"], max_bytes, end))).hexdigest()
        boundaries.append((end, token))

    boundaries.append((len(rows), None))
    for (start, token), (stop, next_token) in pairwise(boundaries):
        if cursor == token:
            return rows[start:stop], {**info, **bounds(start, stop), "next_cursor": next_token}
    raise ValueError("财务分页游标无效，查询范围或数据版本可能已变化，请从第一页重新查询。")


def select_financial_records(
    records, *, periods: int, code: str, provider_id: str, as_of: str | None = None,
    frequency: str = "quarterly", cursor: str | None = None, max_bytes: int = 60_000,
) -> tuple[list[dict], dict]:
    """返回本页记录及整个查询的实际报告期、缺期和续页信息。

    不读取时钟。未指定截至日时以来源已提供的报告为准，缺少公告日时不推断披露时间。
    翻页需重新传入同一次查询的完整记录。游标只校验内容和范围，授权由调用方负责。
    """
    if type(periods) is not int or not 1 <= periods <= 20:
        raise ValueError("财务报告期数须为 1 到 20 的整数。")
    if frequency not in ("quarterly", "annual"):
        raise ValueError("财务报告频率须为 quarterly 或 annual。")
    if as_of is not None and (not isinstance(as_of, str) or _day(as_of) != as_of):
        raise ValueError("截至日须为有效的 YYYYMMDD 日期。")
    if type(max_bytes) is not int or max_bytes <= 0:
        raise ValueError("分页字节上限须为正整数。")
    if not all(isinstance(s, str) and s.strip() for s in (code, provider_id)):
        raise ValueError("财务查询缺少证券代码或数据源。")
    if not isinstance(records, (list, tuple)):
        raise ValueError("财务摘要须为记录列表。")
    for row in records:
        if not isinstance(row, dict) or not all(isinstance(k, str) for k in row):
            raise ValueError("财务记录格式无效。")
        for field in ("ts_code", "symbol", "code", "证券代码", "股票代码"):
            if field not in row:
                continue
            plain = code.strip().upper().partition(".")[0]
            qualified = plain + (".SH" if plain.startswith("6") else ".SZ")
            if code.strip().upper() not in (plain, qualified) or str(row[field]).strip().upper() not in (plain, qualified):
                raise ValueError("财务记录与查询证券代码不匹配。")

    version = sha256(_encode(records)).hexdigest()
    rows, found, missing = _select(records, periods, as_of, frequency)
    info = {
        "report_periods": found, "missing_periods": missing,
        "latest_period": found[0] if found else None, "frequency": frequency, "as_of": as_of,
        "data_version": version, "total_records": len(rows),
    }
    return _page(rows, info, (code, provider_id, periods, as_of, frequency), cursor, max_bytes)
