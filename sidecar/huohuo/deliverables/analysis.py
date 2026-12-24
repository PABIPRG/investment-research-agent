"""Governed analysis accepts prose and named calculations, never a second raw-table API."""
from __future__ import annotations

import re
import unicodedata

from ..contracts import Invalid


def calculations(spec):
    """Resolve requested computations before accessing any source content."""
    selected = {}
    tables = spec.get("tables", [])
    if not isinstance(tables, list):
        raise Invalid("分析表格式无效")
    for table in tables:
        if not isinstance(table, dict) or not isinstance(table.get("rows"), list):
            raise Invalid("模型整理表须提供行")
        for row in table["rows"]:
            if not isinstance(row, dict):
                raise Invalid("分析表行格式无效")
            for value in row.values():
                if isinstance(value, dict):
                    eid = value.get("evidence_id")
                    if (set(value) != {"calculation","evidence_id"} or not isinstance(eid, str)
                            or value["calculation"] != "covered_count"):
                        raise Invalid("请使用可核实的覆盖数量，不能填写自定义公式或结果")
                    selected[eid] = ["covered_count"]
    return selected


def _normalize(text):
    return unicodedata.normalize("NFKC",text).strip().casefold()


def _label(text):
    # Spacing and punctuation can change when the same caption is quoted.
    return "".join(c for c in _normalize(text) if c.isalnum())


# Numerical prose is not a calculation. Parse the few supported reporting
# periods as units, then accept ordinary words, not standalone number tokens.
_PERIOD = re.compile(
    r"(?<![\d.])(?:(?:19|20)[0-9]{2}|(?:一九|二[〇零])[〇零一二三四五六七八九]{2})\s*年"
    r"|(?<![a-z\d])(?:(?:19|20)[0-9]{2}\s*)?q[1-4](?![\d.])"
    r"|第?[一二三四1-4]\s*季(?:度|报)|前[三3]季度"
)
# Several ordinary Chinese words contain characters with a Unicode numeric
# value (e.g. 参, 陆, 京). Match whole words, never exempt a digit in isolation.
_WORDS = re.compile(
    r"一方面|进一步|[上下前后]一[步期轮]|一致|统一|单一|同一|不一|一体化|"
    r"一并|一般|一项项|一部分|一定|一些|一直|一旦|一手资料|两[地市者端边岸家类]|第三方|"
    r"零售|零部件|零星|零散|参[考照与股投加数阅会]|[大内登着]陆|陆[运续地]|"
    r"[北南]京|京东|什么|挂钩|脱钩|拐点|征兆|万科|五粮液|三一重工|四舍五入"
)
_NUMBER_WORD = re.compile(
    r"(?<![a-z])(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|"
    r"fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion)(?![a-z])"
)


def _prose(value):
    # NFKC can turn a Roman numeral into letters. Check the original category
    # as well, including hidden separators, superscripts and enclosed digits.
    if any(unicodedata.category(c) in ("Cf","No","Nl") and c!="〇" for c in value):
        return False
    words = _WORDS.sub(" ",_PERIOD.sub(" ",_normalize(value)))
    return not any(c.isnumeric() or c=="○" for c in words) and not _NUMBER_WORD.search(words)


class Analysis:
    def __init__(self, sources):
        self.sources = sources
        # A restricted receipt can contain just the first fact. Absence of a
        # number from this receipt can never prove that the model calculated it.
        self.labels = set()
        for source in sources.values():
            data = source.get("data") or {}
            if not isinstance(data,dict):
                continue
            for name in ("items","records","rows"):
                rows = data.get(name)
                if not isinstance(rows,list):
                    continue
                for row in rows:
                    if isinstance(row, dict):
                        self.labels.update(_label(v) for v in row.values() if isinstance(v,str))
        self.labels.discard("")

    def narrative(self, value):
        if not isinstance(value, str):
            raise Invalid("模型整理仅接受文字结论或程序计算，原始数值请按证据导出")
        normalized = _label(value)
        if (not _prose(value) or normalized in self.labels
                or any(len(label)>=4 and label in normalized for label in self.labels)):
            raise Invalid("分析摘要不能转录明细或手填数值，请使用证据导出或程序计算")
        return value

    def value(self, value, column):
        if value is None:
            return None
        if not isinstance(value,dict):
            if column["type"]!="text":
                raise Invalid("分析数值必须引用程序计算，不能在列中填写原始数据")
            return self.narrative(value)
        source = self.sources.get(value["evidence_id"])
        if column["type"] != "number" or not source or source.get("receipt_version") != 1:
            raise Invalid("覆盖数量须引用本次研究的工具回执并使用数值列")
        data = source.get("data")
        count = data.get("covered_count") if isinstance(data,dict) else None
        if type(count) is not int or count < 0:
            raise Invalid("本次资料没有可核实的覆盖数量")
        return count
