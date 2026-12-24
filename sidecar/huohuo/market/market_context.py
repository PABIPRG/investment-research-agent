"""Optional market-wide context for briefs; failures never hide price evidence."""
from __future__ import annotations

from .contracts import envelope, number
from .http import read_json
from .scan import FS


BREADTH_FIELDS = "f3,f12,f14"


def _rows(value):
    if isinstance(value, dict):
        return [row for row in value.values() if isinstance(row, dict)]
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def fetch_breadth(*, deadline=None):
    """Count up/down/suspended stocks from one bounded Eastmoney snapshot."""
    raw = read_json(
        "https://push2.eastmoney.com/api/qt/clist/get",
        {
            "pn": "1",
            "pz": "6000",
            "po": "1",
            "np": "1",
            "ut": "bd1d9ddb04089700cf9c27f6f7426281",
            "fltt": "2",
            "invt": "2",
            "fid": "f3",
            "fs": FS,
            "fields": BREADTH_FIELDS,
        },
        timeout=(3, 7),
        retry_timeouts=False,
        retry_connections=False,
    )
    data = raw.get("data") if isinstance(raw, dict) else None
    rows = _rows(data.get("diff")) if isinstance(data, dict) else []
    changes = []
    limit_up, limit_down = [], []
    for row in rows:
        change = number(row.get("f3"))
        if change is None:
            continue
        code, name = str(row.get("f12") or ""), str(row.get("f14") or "")
        item = {"code": code, "name": name, "pct_change": change}
        changes.append(item)
        threshold = 19 if code.startswith(("300", "301", "688", "689")) else 4.5 if "ST" in name.upper() else 9.5
        if change >= threshold:
            limit_up.append(item)
        elif change <= -threshold:
            limit_down.append(item)
    if not changes:
        return envelope(
            "eastmoney",
            {},
            status="unavailable",
            complete=False,
            warnings=["全 A 涨跌家数快照为空，不能据此判断市场广度"],
        )
    total = number(data.get("total")) if isinstance(data, dict) else None
    complete = total is not None and int(total) == len(changes)
    return envelope(
        "eastmoney",
        {
            "up_count": sum(item["pct_change"] > 0 for item in changes),
            "down_count": sum(item["pct_change"] < 0 for item in changes),
            "flat_count": sum(item["pct_change"] == 0 for item in changes),
            "limit_up_candidates": len(limit_up),
            "limit_down_candidates": len(limit_down),
            "limit_up_samples": sorted(limit_up, key=lambda item: -item["pct_change"])[:5],
            "limit_down_samples": sorted(limit_down, key=lambda item: item["pct_change"])[:5],
            "sample_count": len(changes),
            "universe_total": int(total) if total is not None else None,
            "universe": "沪深 A 股全市场快照",
        },
        as_of=None,
        complete=complete,
        warnings=[
            "涨跌停为涨跌幅阈值候选，不是交易所最终确认，且可能遗漏特殊证券口径。",
            "来源未提供逐条快照时间；该广度只作盘前背景，不单独触发交易或提醒。",
        ],
    )


def _value(row, *keys):
    for key in keys:
        if key in row and row[key] not in (None, "", "-"):
            return row[key]
    return None


def fetch_industry_context(*, deadline=None):
    """Return same-source industry strength and raw net-flow observations."""
    import akshare as ak

    frame = ak.stock_fund_flow_industry(symbol="即时")
    records = frame.to_dict(orient="records") if frame is not None else []
    normalized = []
    for row in records:
        if not isinstance(row, dict):
            continue
        board = _value(row, "行业", "板块", "名称")
        change = number(_value(row, "行业-涨跌幅", "涨跌幅"))
        net_flow = number(_value(row, "净额", "净流入"))
        if not isinstance(board, str) or not board.strip():
            continue
        normalized.append(
            {
                "board": board.strip(),
                "pct_change": change,
                "net_flow_source_value": net_flow,
                "leader": _value(row, "领涨股", "领涨股票"),
                "leader_pct_change": number(_value(row, "领涨股-涨跌幅", "领涨股涨跌幅")),
            }
        )
    if not normalized:
        return envelope(
            "akshare.stock_fund_flow_industry(即时)",
            {},
            status="unavailable",
            complete=False,
            warnings=["行业强弱与资金流接口返回空数据"],
        )
    ranked_change = [row for row in normalized if row["pct_change"] is not None]
    ranked_flow = [row for row in normalized if row["net_flow_source_value"] is not None]
    return envelope(
        "akshare.stock_fund_flow_industry(即时)",
        {
            "items": normalized,
            "board_count": len(normalized),
            "top_by_change": sorted(ranked_change, key=lambda row: -row["pct_change"])[:5],
            "bottom_by_change": sorted(ranked_change, key=lambda row: row["pct_change"])[:5],
            "top_by_net_flow": sorted(
                ranked_flow, key=lambda row: -row["net_flow_source_value"]
            )[:5],
            "net_flow_unit": "source_native_unknown",
        },
        as_of=None,
        complete=False,
        warnings=[
            "行业分类为同花顺口径，与申万分类不完全一致。",
            "净额沿用来源页面原值，单位未独立核验，不换算、不据此单独形成联系结论。",
            "来源未提供本条汇总的统一快照时间。",
        ],
    )
