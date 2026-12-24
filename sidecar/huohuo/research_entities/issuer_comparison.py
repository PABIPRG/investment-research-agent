"""Bounded comparisons for one verified issuer. Preserve revisions and both original locators."""
from collections import defaultdict
from decimal import Decimal
import re
import unicodedata

from ..execution import digest

_COMMON = ("issuer_ref", "period_start", "period_end", "scope", "period_basis", "currency", "unit")


def _compare(a, h, metric):
    if a is None or h is None:
        return {"status":"missing"}
    if (not a["comparable"] or not h["comparable"] or any(a.get(k) != h.get(k) for k in _COMMON)
            or not all(r.get("revision") and r.get("basis",{}).get(metric) for r in (a,h))):
        return {"status":"incompatible"}
    if a.get(metric) is None or h.get(metric) is None:
        return {"status":"missing"}
    if a["accounting_standard"] == h["accounting_standard"]:
        if a[metric] != h[metric]:
            return {"status":"conflict","note":"相同口径出现不同数字，须先复核两份原文。"}
        return {"status":"same", "amount":a[metric]}
    diff = Decimal(str(h[metric])) - Decimal(str(a[metric]))
    return {"status":"different_standards", "h_minus_a":int(diff) if diff == int(diff) else float(diff),
            "reason_status":"unverified", "note":"差额按港股报表减境内报表计算，缺少获准核实的调节明细，具体原因尚未核实。"}


def financial_comparison(a_rows, h_rows):
    a = {r["period_end"]:r for r in a_rows}
    h = {r["period_end"]:r for r in h_rows}
    out = []
    for day in sorted(set(a) | set(h),reverse=True):
        left,right = a.get(day),h.get(day)
        comp = {key:_compare(left,right,key) for key in ("revenue","parent_profit")}
        item = {"period":day,**comp}
        if left and right and left.get("currency")==right.get("currency") and left.get("unit")==right.get("unit"):
            item.update(currency=left["currency"],unit=left["unit"])
        out.append(item)
    return out


# Normalize a small set of unambiguous filing terms. Unrecognized text and all
# amounts/dates remain in the key; similar-looking documents do not suffice.
_TRADITIONAL = str.maketrans("關於報發實施準進終權轉讓結變動議業績營銷數據東購聯簽書決劃",
                             "关于报发实施准进终权转让结变动议业绩营销数据东购联签书决划")
_STAGES = [
    ("correction",r"更正|修正|修订|修訂|勘误|更改|corrigendum|correction|revised|clarification"),
    ("termination",r"终止|取消|失效|termination|cancell?ation"),
    ("completion",r"完成|实施|执行|completion|implemented"),
    ("approval",r"批准|通过|核准|获批|approval|approved"),
    ("proposal",r"提议|建议|拟|预案|proposed|proposal"),
]


def _canonical(raw, names):
    title=unicodedata.normalize("NFKC", raw).translate(_TRADITIONAL).casefold()
    value=re.sub(r"\s+", "", title)
    for name in sorted({n for n in names if n},key=len,reverse=True):
        label = re.sub(r"\s+","",name.translate(_TRADITIONAL).casefold())
        if value.startswith(label) and len(value)>len(label):
            value = re.sub(r"^(?:股份有限公司|有限公司|股份|[-:])", "", value[len(label):])
            break
    stage=next((s for s,p in _STAGES if re.search(p,title)),"disclosure")
    value=re.sub(r"^(?:h股公告[:：]?|自愿公告[:：]?|关于)","",value)
    value=re.sub(r"(?:的)?公告$","",value)
    if stage == "correction":
        value = re.sub(r"(?:的)?(?:更正|修正|修订|修訂|勘误|更改)$", "", value)
        value = re.sub(r"^(?:corrigendum|correction)(?:to|of)", "", value)
    if value in ("配售h股","h股配售","placingofhshares","placementofhshares"):
        value="h_share_placement"
    return stage, value


def _revision(event, result, subjects):
    """Only a specific earlier original in the same disclosure market proves a revision."""
    candidates = set()
    explicit = False
    for ref in event["references"]:
        target = ref.get("corrects_announcement_id")
        if target:
            explicit = True
            matched = {item["event_id"] for item in result if item is not event
                       for old in item["references"] if old["market"] == ref["market"]
                       and old["id"] == target and old["published_at"] < ref["published_at"]}
            if len(matched) != 1:
                return {"status":"unverified"}
            candidates.update(matched)
    if explicit and len(candidates) == 1:
        return {"status":"verified", "corrects_event_id":candidates.pop()}
    if not explicit:
        # A title match is only a lead for reading the originals. Never replace
        # the initial terms or amounts on this basis.
        subject = subjects[event["event_id"]]
        first = min(ref["published_at"] for ref in event["references"])
        candidates = {item["event_id"] for item in result if subject[0] and item["stage"] != "correction"
                      and subjects[item["event_id"]] == subject
                      and all(ref["published_at"] < first for ref in item["references"])}
        if len(candidates) == 1:
            return {"status":"unverified", "candidate_event_id":candidates.pop()}
    return {"status":"unverified"}


def disclosure_events(a_rows, h_rows, relation, names):
    groups, subjects, seen = defaultdict(list), {}, set()
    for market,rows in (("CN",a_rows),("HKEX",h_rows)):
        for row in rows:
            title = row.get("公告标题") or row.get("title") or ""
            stamp = str(row.get("公告时间") or row.get("date") or "")
            stage, value = _canonical(title,names)
            day = stamp[:10]
            terms = {k:row[k] for k in ("terms","effective_date","share_class","event_id") if k in row}
            ref = {"market":market,"title":title,"published_at":stamp,
                   "url":row.get("公告链接") or row.get("url"), "id":row.get("announcementId")}
            if row.get("corrects_announcement_id"):
                ref["corrects_announcement_id"] = row["corrects_announcement_id"]
            key = [relation["issuer_id"],stage,value,day,terms]
            version = digest([key,ref])
            if version in seen:
                continue
            seen.add(version)
            if not value or not re.fullmatch(r"\d{4}-\d{2}-\d{2}",day) or not ref["url"]:
                key.append(version)
            groups[digest(key)].append((stage,ref,value,terms))
    result = []
    for key,group in groups.items():
        # Two different filings on the same market may be distinct events.
        separate = len({item[1]["market"] for item in group}) != len(group)
        for members in ([[item] for item in group] if separate else [group]):
            refs = [item[1] for item in members]
            event_id = digest([key,refs]) if separate else key
            subjects[event_id] = members[0][2:]
            result.append({"event_id":event_id, "stage":members[0][0],"references":refs})
    for item in result:
        if item["stage"] == "correction":
            item["revision"] = _revision(item,result,subjects)
    return sorted(result,key=lambda item:(max(ref["published_at"] for ref in item["references"]),
                                          item["event_id"]),reverse=True)
