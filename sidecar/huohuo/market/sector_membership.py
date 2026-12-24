"""国证指数官方调样表的时点成分读取。

公开详情接口即使传入历史月份也可能返回最新样本，因此这里不把该接口当作
历史证据。本模块只读取国证指数站点的“历史调样”工作簿，并保留重建方法、
下载时间与内容哈希，供策略回测审查是否使用了当时未知的板块成员。
"""
from __future__ import annotations

import hashlib
import io
import math
import re
import time
from datetime import date, datetime, timezone
from urllib.parse import urlsplit

from ..research_entities.toolbox.context import ToolUnavailable

# 只收入口径明确、且官方历史调样下载已实际验证可解析的指数。别名必须是同一
# 指数范围，不能把范围更窄的主题（例如 CPO）偷偷替换成宽行业指数。
INDEXES = {
    "970035": {"name": "深证光伏", "expected_size": 50, "aliases": ("深证光伏", "光伏", "光伏板块")},
    "CN5082": {"name": "国证航天", "expected_size": 50, "aliases": ("国证航天", "航天", "航天板块")},
    "970050": {"name": "深证卫星导航", "expected_size": 50, "aliases": ("深证卫星导航", "卫星导航", "卫星导航板块")},
    "980018": {"name": "卫星通信", "expected_size": 50, "aliases": ("国证卫星通信", "卫星通信", "卫星通信板块")},
    "399368": {"name": "国证军工", "expected_size": 50, "aliases": ("国证军工", "军工", "军工板块")},
    "399389": {"name": "国证通信", "expected_size": 70, "aliases": ("国证通信", "通信", "通信板块")},
    "399363": {"name": "国证算力", "expected_size": 50, "aliases": ("国证算力", "算力", "算力板块")},
}
ENDPOINT = "https://www.cnindex.com.cn/sample-detail/download-adjustment"
CURRENT_ENDPOINT = "https://www.cnindex.com.cn/sample-detail/detail"
MAX_RESPONSE = 1_000_000
MAX_ROWS = 5_000
HEADERS = ("开始日期", "结束日期", "样本代码", "样本简称", "所属行业", "调整类型")
TYPES = {"OLD", "+", "-", "备选"}


def _day(value, label):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            pass
    raise ToolUnavailable(f"国证调样表 {label} 格式无效，未重建历史成分")


def _code(value):
    if isinstance(value, bool) or value in (None, ""):
        raise ToolUnavailable("国证调样表证券代码无效，未重建历史成分")
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            raise ToolUnavailable("国证调样表证券代码无效，未重建历史成分")
        value = int(value)
    text = str(value).strip()
    if not re.fullmatch(r"\d{1,6}(?:\.0)?", text):
        raise ToolUnavailable("国证调样表证券代码无效，未重建历史成分")
    return text.split(".")[0].zfill(6)


def parse_adjustments(content):
    """把官方工作簿解析成有界、已校验的调样区间记录。"""
    if not isinstance(content, (bytes, bytearray)) or not 4 < len(content) <= MAX_RESPONSE:
        raise ToolUnavailable("国证调样表响应为空或超过大小限制，未重建历史成分")
    try:
        from openpyxl import load_workbook

        # 国证文件的工作表 dimension 元数据只声明了首列；openpyxl 的 read_only
        # 模式会据此截断其余列，因此必须普通加载（文件有 1 MB/5,000 行硬上限）。
        book = load_workbook(io.BytesIO(content), read_only=False, data_only=True)
        sheet = book.active
        rows = sheet.iter_rows(values_only=True)
        header = tuple(next(rows))
        if header[: len(HEADERS)] != HEADERS:
            raise ToolUnavailable("国证调样表字段已变化，未重建历史成分")
        records = []
        for raw in rows:
            if raw is None or all(value is None for value in raw[: len(HEADERS)]):
                continue
            if len(records) >= MAX_ROWS:
                raise ToolUnavailable("国证调样表超过行数限制，未重建历史成分")
            start, end, code, name, industry, kind = raw[: len(HEADERS)]
            start, end = _day(start, "开始日期"), _day(end, "结束日期")
            if start > end or kind not in TYPES or not isinstance(name, str) or not name.strip():
                raise ToolUnavailable("国证调样表存在非法区间、类型或名称，未重建历史成分")
            if kind == "备选":
                continue
            records.append({
                "start": start,
                "end": end,
                "code": _code(code),
                "name": name.strip()[:80],
                "industry": str(industry or "").strip()[:80],
                "type": kind,
            })
    except ToolUnavailable:
        raise
    except Exception:
        raise ToolUnavailable("国证调样工作簿无法解析，未重建历史成分") from None
    if not records:
        raise ToolUnavailable("国证调样表没有可用记录，未重建历史成分")
    return records


def _download(index_code, session=None):
    import requests

    if index_code not in INDEXES:
        raise ToolUnavailable("该名称没有已接入的官方指数历史调样来源")
    owned = session is None
    client = requests.Session() if owned else session
    try:
        if owned:
            # 与项目其他公开来源一致，不把用户代理环境中的凭据转发给数据商。
            client.trust_env = False
        from ..data_plane.transport import before_http
        before_http(ENDPOINT)
        response = client.get(
            ENDPOINT,
            params={"indexcode": index_code},
            timeout=(4, 20),
            allow_redirects=False,
            headers={"Accept": "application/octet-stream", "User-Agent": "Huohuo-Research/1.0"},
        )
        if (
            response.status_code != 200
            or urlsplit(response.url).netloc != "www.cnindex.com.cn"
            or len(response.content) > MAX_RESPONSE
        ):
            raise ToolUnavailable("国证官方调样来源不可用或返回超出边界，未重建历史成分")
        return response.content
    except ToolUnavailable:
        raise
    except Exception:
        raise ToolUnavailable("国证官方调样来源请求失败，未重建历史成分") from None
    finally:
        if owned:
            client.close()


def adjustments(index_code="970035", *, session=None, clock=time.time):
    """返回已校验的调样区间及证据；不把“备选”算作指数样本。"""
    content = _download(index_code, session)
    records = parse_adjustments(content)
    return {
        "index_code": index_code,
        "index_name": INDEXES[index_code]["name"],
        "records": records,
        "source": "cni:historical-sample-adjustment",
        "source_url": ENDPOINT,
        "fetched_at": datetime.fromtimestamp(clock(), timezone.utc).isoformat(),
        "sha256": hashlib.sha256(content).hexdigest(),
        "row_count": len(records),
    }


def members_as_of(index_code="970035", as_of=None, *, session=None, clock=time.time):
    """重建指定交易日的正式样本。

    国证历史调样表用 ``OLD`` 表示本轮保留、``+`` 表示本轮纳入、``-`` 表示本轮
    调出；临时调整区间没有 ``OLD``，只包含一进一出或其中一侧。重建时先取
    最近的正式调样区间（OLD + +），再叠加当日生效的临时 +/- 调整。备选样本
    不计入正式成分。
    """
    if index_code not in INDEXES:
        raise ToolUnavailable("该名称没有已接入的官方指数历史调样来源")
    if as_of is None:
        day = datetime.now(timezone.utc).date()
    elif isinstance(as_of, date):
        day = as_of
    elif isinstance(as_of, str):
        try:
            day = date.fromisoformat(as_of)
        except ValueError:
            raise ToolUnavailable("历史成分查询日期无效") from None
    else:
        raise ToolUnavailable("历史成分查询日期无效")
    evidence = adjustments(index_code, session=session, clock=clock)
    records = evidence["records"]
    coverage = [min(item["start"] for item in records), max(item["end"] for item in records)]
    if not coverage[0] <= day <= coverage[1]:
        raise ToolUnavailable(
            f"{INDEXES[index_code]['name']}官方调样区间为 {coverage[0]} 至 {coverage[1]}，"
            f"不覆盖 {day}；未用当前名单回填历史"
        )
    periods = {}
    for item in records:
        key = (item["start"], item["end"])
        periods.setdefault(key, []).append(item)
    regular = [
        (key, items)
        for key, items in periods.items()
        if key[0] <= day <= key[1] and any(item["type"] == "OLD" for item in items)
    ]
    if not regular:
        raise ToolUnavailable("该日没有唯一可判定的正式调样区间；未猜测历史成分")
    # 国证有时在半年区间内再做一次完整替换，临时区间同样列出 OLD。此时选择
    # 开始日最新、并覆盖该日的完整区间；没有 OLD 的短区间才是增量叠加。
    (period_start, period_end), base_rows = max(regular, key=lambda item: item[0][0])
    members = {}
    for item in base_rows:
        if item["type"] in {"OLD", "+"}:
            members[item["code"]] = {
                "code": item["code"],
                "name": item["name"],
                "industry": item["industry"],
            }
    temporary = []
    relevant = [(period_start, period_end)]
    for key, items in sorted(periods.items()):
        if key[0] <= day <= key[1] and not any(item["type"] == "OLD" for item in items):
            temporary.append([key[0].isoformat(), key[1].isoformat()])
            relevant.append(key)
            for item in items:
                if item["type"] == "+":
                    members[item["code"]] = {
                        "code": item["code"],
                        "name": item["name"],
                        "industry": item["industry"],
                    }
                elif item["type"] == "-":
                    members.pop(item["code"], None)
    current_catalog_size = INDEXES[index_code]["expected_size"]
    return {
        "index_code": index_code,
        "index_name": evidence["index_name"],
        "as_of": day.isoformat(),
        "members": [members[code] for code in sorted(members)],
        "member_count": len(members),
        "current_catalog_sample_size": current_catalog_size,
        "warnings": [],
        "derivation": "official_adjustment_ranges_v1",
        "base_period": [period_start.isoformat(), period_end.isoformat()],
        "temporary_periods": temporary,
        "membership_valid_from": max(item[0] for item in relevant).isoformat(),
        "membership_valid_to": min(item[1] for item in relevant).isoformat(),
        "source": evidence["source"],
        "source_url": evidence["source_url"],
        "fetched_at": evidence["fetched_at"],
        "sha256": evidence["sha256"],
        "coverage": [coverage[0].isoformat(), coverage[1].isoformat()],
        "notice": "成分由官方历史调样区间重建，不等同于国证直接提供的逐日历史快照；历史样本数可能随指数扩容调整，不按当前样本数补齐。",
    }


def sources():
    """供设置/数据源说明读取的静态目录，不代表调用时一定在线。"""
    return {
        "sector_history": [{
            "index_code": code,
            "index_name": meta["name"],
            "expected_sample_size": meta["expected_size"],
            "source": "国证指数官方历史调样工作簿",
            "url": ENDPOINT,
            "aliases": list(meta["aliases"]),
        } for code, meta in INDEXES.items()]
    }


def official_index_for(name):
    """按明确的同义名称匹配官方指数；不做模糊包含，避免扩宽主题口径。"""
    normalized = str(name or "").strip().lower().replace(" ", "")
    for code, meta in INDEXES.items():
        if normalized in {item.lower() for item in meta["aliases"]} or normalized == code.lower():
            return code
    return None


def current_members(index_code, *, session=None, clock=time.time):
    """读取国证公开详情页的当前正式样本；只声明抓取时快照，绝不当历史。"""
    import requests

    if index_code not in INDEXES:
        raise ToolUnavailable("该名称没有已接入的官方指数当前样本来源")
    owned = session is None
    client = requests.Session() if owned else session
    try:
        if owned:
            client.trust_env = False
        from ..data_plane.transport import before_http
        before_http(CURRENT_ENDPOINT)
        response = client.get(
            CURRENT_ENDPOINT,
            params={"indexcode": index_code, "pageNum": "1", "rows": "1000"},
            timeout=(4, 20),
            allow_redirects=False,
            headers={"Accept": "application/json", "User-Agent": "Huohuo-Research/1.0"},
        )
        if (
            response.status_code != 200
            or urlsplit(response.url).netloc != "www.cnindex.com.cn"
            or len(response.content) > MAX_RESPONSE
        ):
            raise ToolUnavailable("国证官方当前样本来源不可用或返回超出边界")
        payload = response.json()
        if payload.get("code") != 200:
            raise ToolUnavailable("国证官方当前样本返回业务错误")
        rows = ((payload.get("data") or {}).get("rows")) or []
        if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
            raise ToolUnavailable("国证官方当前样本为空或超出边界")
        members, stamps = {}, set()
        for row in rows:
            if not isinstance(row, dict):
                raise ToolUnavailable("国证官方当前样本行格式无效")
            code, name, stamp = str(row.get("seccode") or ""), str(row.get("secname") or "").strip(), str(row.get("dateStr") or "")
            _day(stamp, "当前样本日期")
            if not re.fullmatch(r"\d{6}", code) or not name:
                raise ToolUnavailable("国证官方当前样本存在非法代码或名称")
            stamps.add(stamp[:10])
            if code in members and members[code] != name:
                raise ToolUnavailable("国证官方当前样本同一代码名称冲突")
            members[code] = name
        expected = INDEXES[index_code]["expected_size"]
        if len(members) != expected or len(stamps) != 1:
            raise ToolUnavailable(f"国证官方当前样本应有 {expected} 只且日期一致，实际 {len(members)} 只，未采用")
        return {
            "index_code": index_code,
            "canonical_name": INDEXES[index_code]["name"],
            "as_of": next(iter(stamps)),
            "members": [{"code": code, "name": members[code]} for code in sorted(members)],
            "member_count": len(members),
            "source": "cni:index-current-constituents",
            "source_url": CURRENT_ENDPOINT,
            "fetched_at": datetime.fromtimestamp(clock(), timezone.utc).isoformat(),
            "snapshot_kind": "current_snapshot",
            "historical_backtest": False,
            "future_shadow": True,
            "notice": "这是国证公开接口抓取时的当前正式样本，不是历史区间；只能用于当前时点确认和之后开始的影子跟踪。",
        }
    except ToolUnavailable:
        raise
    except Exception:
        raise ToolUnavailable("国证官方当前样本请求或解析失败，未生成标的池") from None
    finally:
        if owned:
            client.close()
