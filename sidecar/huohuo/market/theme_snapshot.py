"""任意同花顺概念/主题的当前完整成分快照。

公开详情页没有历史生效区间，所以本模块只声明“当前快照”。它不把今天的
CPO 或其他主题成员写回过去，也不将范围更窄的主题替换成宽行业指数。
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import urlsplit

from ..research_entities.toolbox.context import ToolUnavailable
from ..research_entities.toolbox.mappings import normalize_ths_name

MAX_MEMBERS = 300
MAX_PAGES = 30
BASE = "https://q.10jqka.com.cn/gn/detail/code/"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
    ),
    "Referer": "https://q.10jqka.com.cn/gn/",
}


def _plain(value):
    return re.sub(r"[\s()（）]", "", str(value or "")).lower()


def _terms(name):
    raw = str(name or "").strip()
    if not 1 <= len(raw) <= 40:
        raise ToolUnavailable("板块名称无效")
    values = [raw]
    for suffix in ("板块", "概念", "主题"):
        if raw.endswith(suffix) and len(raw) > len(suffix):
            values.append(raw[: -len(suffix)].strip())
    values.extend(normalize_ths_name(raw))
    return list(dict.fromkeys(_plain(item) for item in values if _plain(item)))


def _match_concept(frame, name):
    if frame is None or not hasattr(frame, "to_dict"):
        raise ToolUnavailable("同花顺概念名录返回格式无效")
    try:
        rows = [{"name": str(row["name"]), "code": str(row["code"])} for row in frame.to_dict("records")]
    except (KeyError, TypeError, ValueError):
        raise ToolUnavailable("同花顺概念名录返回格式无效") from None
    if not rows:
        raise ToolUnavailable("同花顺概念名录为空")
    terms = _terms(name)
    exact = [row for row in rows if _plain(row["name"]) in terms]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        raise ToolUnavailable(
            "板块名称匹配到多个同花顺概念，未擅自选择："
            + "、".join(f"{item['name']}({item['code']})" for item in exact[:8])
        )
    partial = [
        row for row in rows
        if any(term in _plain(row["name"]) or _plain(row["name"]) in term for term in terms)
    ]
    if len(partial) == 1:
        return partial[0]
    if len(partial) > 1:
        raise ToolUnavailable(
            f"“{name}”匹配到多个同花顺概念，请使用完整名称："
            + "、".join(f"{item['name']}({item['code']})" for item in partial[:8])
        )
    raise ToolUnavailable(f"同花顺概念名录中没有匹配“{name}”的板块")


def current_snapshot(ctx, name, clock):
    """读取一个概念的完整当前名单；页数不完整或超过策略上限时拒绝。"""
    from ..research_entities.toolbox.handlers.fund_index import _parse_ths_constituents

    try:
        frame = ctx.call_akshare("stock_board_concept_name_ths")
    except Exception:
        raise ToolUnavailable("同花顺概念名录本次不可用，未解析板块") from None
    matched = _match_concept(frame, name)
    board_code = matched["code"]
    if not re.fullmatch(r"\d{1,10}", board_code):
        raise ToolUnavailable("同花顺概念代码格式异常，未读取成分")
    base_url = BASE + board_code + "/"
    if urlsplit(base_url).netloc != "q.10jqka.com.cn":
        raise ToolUnavailable("概念来源地址不在允许站点")
    members, total_pages, first_total = {}, None, None
    try:
        for page in range(1, MAX_PAGES + 1):
            url = base_url if page == 1 else base_url + f"page/{page}/"
            html = ctx.http_get_text(url, headers=HEADERS, encoding="gbk")
            records, pages = _parse_ths_constituents(html)
            if page == 1:
                first_total = pages
                total_pages = pages
                if not records:
                    raise ToolUnavailable("同花顺概念页没有解析到成分，未生成标的池")
            if total_pages is not None and total_pages > MAX_PAGES:
                raise ToolUnavailable("该概念页数超过有界读取上限，未生成不完整标的池")
            for record in records:
                code = str(record.get("股票代码", "")).strip()
                label = str(record.get("股票简称", "")).strip()
                if not re.fullmatch(r"\d{6}", code) or not label:
                    raise ToolUnavailable("同花顺概念成分存在非法代码或名称，未生成标的池")
                existing = members.get(code)
                if existing is not None and existing != label:
                    raise ToolUnavailable("同花顺概念成分同一代码出现冲突名称，未生成标的池")
                members[code] = label
                if len(members) > MAX_MEMBERS:
                    raise ToolUnavailable("该概念完整成分超过策略上限 300 只，请缩小主题范围")
            if total_pages is None:
                # 没有总页数时一旦空页即结束；始终受 MAX_PAGES 约束。
                if page > 1 and not records:
                    break
            elif page >= total_pages:
                break
        else:
            if total_pages is None or total_pages > MAX_PAGES:
                raise ToolUnavailable("该概念页数无法在安全上限内确认完整，未生成标的池")
    except ToolUnavailable:
        raise
    except Exception:
        raise ToolUnavailable("同花顺概念成分页本次不可用，未生成不完整标的池") from None
    if not members:
        raise ToolUnavailable("该概念当前没有可用成分")
    if total_pages is not None:
        complete = total_pages <= MAX_PAGES
    else:
        # 无分页提示时只有抓取到空页才能确认结束；上面对空页未保存records直接结束。
        complete = True
    if not complete:
        raise ToolUnavailable("概念成分分页未能确认完整，未生成标的池")
    now = clock()
    stamp = datetime.fromtimestamp(now, timezone.utc)
    from zoneinfo import ZoneInfo

    local_day = datetime.fromtimestamp(now, ZoneInfo("Asia/Shanghai")).date().isoformat()
    return {
        "query": str(name).strip(),
        "canonical_name": matched["name"],
        "concept_code": board_code,
        "as_of": local_day,
        "members": [{"code": code, "name": members[code]} for code in sorted(members)],
        "member_count": len(members),
        "source": "ths:concept-current-page",
        "source_url": base_url,
        "fetched_at": stamp.isoformat(),
        "snapshot_kind": "current_snapshot",
        "historical_backtest": False,
        "future_shadow": True,
        "notice": (
            "这是抓取时的同花顺当前概念完整名单，不是历史时点成分；只能作为当前快照"
            "用于之后开始的影子跟踪，不能回填到过去做历史板块回测。"
        ),
    }
