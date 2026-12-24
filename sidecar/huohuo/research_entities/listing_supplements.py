"""Join exchange-published names and code changes to an already verified stock list."""
import re
import time
import unicodedata
from contextlib import closing
from datetime import datetime
from io import BytesIO
from zipfile import ZipFile, BadZipFile

import requests

from . import exchange_directory as directory
from .market_directory import BSE_SOURCE, BSE_CODES

HK_NAMES_URL = "https://www.hkex.com.hk/chi/services/trading/securities/securitieslists/ListOfSecurities_c.xlsx"
SPLIT_DAY = "2025-10-09"


def bse_aliases(rows, body, *, complete=False):
    from bs4 import BeautifulSoup

    doc = BeautifulSoup(body.decode("utf-8-sig"), "html.parser")
    table, old = {}, set()
    header = footer = False
    for tr in doc.select("tr"):
        cells = [c.get_text(strip=True) for c in tr.select("td, th")]
        if not header:
            header = cells == ["序号", "证券简称", "上市日期", "旧代码", "新代码"]
            continue
        if len(cells)==1 and cells[0].startswith("注"):
            footer = True
            continue
        if not cells:
            continue
        if footer or len(cells) != 5:
            raise ValueError("北交所换码表缺列")
        number, name, day, before, after = cells
        if (number != str(len(table) + 1) or not name or after in table or before in old
                or not re.fullmatch(r"[48][0-9]{5}", before) or not re.fullmatch(r"92[0-9]{4}", after)):
            raise ValueError("北交所换码表序号或映射冲突")
        old.add(before)
        table[after] = (before, name, datetime.strptime(day, "%Y/%m/%d").date().isoformat())
    # Unlike today's changing list of stocks this is a single historical
    # conversion. Require its first/last pair, contiguous sequence and footer.
    if not table or complete and (not footer or len(table)<200 or
            next(iter(table)) != "920931" or table["920931"][0] != "872931" or
            next(reversed(table)) != "920010" or table["920010"][0] != "831010" or
            any(table.get(k, (None,))[0] != pair[0] for k, pair in BSE_CODES.items())):
        raise ValueError("北交所换码表缺少核对样本")
    last_issue = max(p[2] for p in table.values())
    result = []
    for row in rows:
        pair, attrs = table.get(row["code"]), dict(row["attributes"])
        names = list(row.get("aliases", ()))
        if pair and pair[1] == row["name"] and attrs.get("listing_date", pair[2]) == pair[2]:
            names.append(pair[0])
            attrs.update(previous_code=pair[0], code_valid_from=SPLIT_DAY, mapping_source=BSE_SOURCE)
        elif pair:
            attrs["mapping_conflict"] = True
        elif complete and last_issue < attrs.get("listing_date", "") < SPLIT_DAY:
            # The original 920 issue predates the change and is absent from the verified old-code list.
            attrs.update(original_code=row["code"], mapping_source=BSE_SOURCE)
        result.append({**row, "aliases": names, "attributes": attrs})
    return result


def chinese_names(rows, body):
    from openpyxl import load_workbook

    stream = BytesIO(body)
    with ZipFile(stream) as archive:
        if sum(i.file_size for i in archive.infolist()) > directory._MAX_UNPACKED:
            raise ValueError("中文名录解压后过大")
    names = {}
    boards = {"股本證券(主板)": "Main Board", "股本證券(GEM)": "GEM", "股本證券(創業板)": "GEM"}
    with closing(load_workbook(stream, read_only=True, data_only=True, keep_links=False)) as book:
        sheet = book["ListOfSecurities"]
        sheet.reset_dimensions()
        stamp = directory._hk_as_of(sheet)
        if any(r.get("directory_as_of",stamp)!=stamp for r in rows):
            raise ValueError("港交所中英文名录日期不一致")
        data = sheet.iter_rows(min_row=3, max_col=32, values_only=True)
        columns = list(next(data))
        keys = ["股份代號","股份名稱","分類","次分類","交易貨幣","國際證券號碼 (ISIN)"]
        if any(columns.count(k) != 1 for k in keys):
            raise ValueError("港交所中文名录表头异常")
        indices = [columns.index(k) for k in keys]
        for number, line in enumerate(data):
            if number >= 100_100:
                raise ValueError("中文名录过大")
            code, name, category, board, currency, isin = (line[i] for i in indices)
            if category != "股本" or board not in boards or not name or not isin:
                continue
            code = directory._hk_code(code)
            if code in names:
                raise ValueError("港交所中文名录柜台重复")
            names[code] = (str(name).strip(), boards[board], "CNY" if currency == "RMB" else currency, isin)
    result = []
    for row in rows:
        attrs = dict(row["attributes"])
        pair = names.get(row["code"])
        aliases = list(row.get("aliases", ()))
        if pair and pair[1:] == (attrs.get("board"), attrs.get("currency"), attrs.get("isin")):
            aliases.extend((pair[0], unicodedata.normalize("NFKC",pair[0])))
            attrs.update(chinese_name=pair[0], name_source=HK_NAMES_URL)
        result.append({**row, "aliases":list(dict.fromkeys(aliases)), "attributes":attrs})
    if rows and rows[0].get("directory_as_of") and sum(
            "chinese_name" in row["attributes"] for row in result) < len(rows)*.9:
        raise ValueError("港交所中文名录可能截断")
    return result


def load_exchange_catalog(exchange):
    rows = directory.load_exchange_catalog(exchange)
    try:
        with requests.Session() as session:
            session.trust_env = False
            session.headers["User-Agent"] = "Mozilla/5.0"
            url = BSE_SOURCE if exchange == "BSE" else HK_NAMES_URL
            body = directory._download(session, exchange, time.monotonic()+10, supplement=url)
        if exchange == "BSE":
            return bse_aliases(rows, body, complete=True)
        return chinese_names(rows, body)
    except (requests.RequestException, ValueError, TypeError, KeyError, BadZipFile, StopIteration):
        # The primary list can still establish a current counter. It cannot prove
        # an absent historical code or Chinese alias when this lookup failed.
        return [{**row, "supplement_unavailable":True} for row in rows]
