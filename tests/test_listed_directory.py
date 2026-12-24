import unittest
from copy import deepcopy

from huohuo.research_entities import market_directory as market
from test_batch_stock_confirmation import exchange_rows
from test_exchange_directory import hk_file


class ListingSupplements(unittest.TestCase):
    def test_official_table_keeps_exact_pairs_and_does_not_derive_a_prefix(self):
        from huohuo.research_entities.listing_supplements import bse_aliases
        table = """<table>
            <tr><td>序号</td><td>证券简称</td><td>上市日期</td><td>旧代码</td><td>新代码</td></tr>
            <tr><td>1</td><td>芭薇股份</td><td>2024/3/29</td><td>837023</td><td>920123</td></tr>
            <tr><td>2</td><td>测试证券</td><td>2022/5/29</td><td>837025</td><td>920183</td></tr>
            </table>"""
        rows = [dict(code="920123",name="芭薇股份",exchange="BSE",kind="stock",attributes={}),
                dict(code="920183",name="另一名称",exchange="BSE",kind="stock",attributes={})]
        enriched = bse_aliases(rows, table.encode())
        self.assertEqual(enriched[0]["attributes"]["previous_code"], "837023")
        self.assertIn("837023", enriched[0]["aliases"])
        self.assertNotIn("previous_code", enriched[1]["attributes"])
        with self.assertRaises(ValueError):
            bse_aliases(rows, table.replace("837025","837023").encode())
        self.assertNotIn("previous_code", rows[0]["attributes"])

    def test_chinese_alias_requires_agreement_on_market_counter_board_and_isin(self):
        from huohuo.research_entities.listing_supplements import chinese_names
        fields = ["股份代號", "股份名稱", "分類", "次分類", "交易貨幣", "國際證券號碼 (ISIN)"]
        rows = exchange_rows("HKEX")
        for row in rows:
            row["attributes"]["board"] = "Main Board"
        table = [["00700","騰訊控股","股本","股本證券(主板)","HKD","KYG875721634"],
                 ["01211","錯誤幣種","股本","股本證券(主板)","CNY","CNE100000296"],
                 ["00285","錯誤標識","股本","股本證券(主板)","HKD","KYG875721634"]]
        data = chinese_names(rows, hk_file(table, headers=fields))
        self.assertIn("騰訊控股", next(d for d in data if d["code"] == "00700")["aliases"])
        self.assertNotIn("錯誤", str(data))
        with self.assertRaises(ValueError):
            chinese_names(rows, hk_file([*table,table[0]], headers=fields))

    def test_changed_counter_identity_must_not_replace_the_healthy_directory(self):
        index = market.ExchangeIndex("HKEX")
        old, _ = index.lookup("00700", {}, exchange_rows, 10, 30, 5)
        rows = exchange_rows("HKEX")
        next(r for r in rows if r["code"] == "00700")["attributes"]["isin"] = "KYG875721635"
        result, evidence = index.lookup("00700", {}, lambda _:rows, 41, 30, 5)
        self.assertEqual(result,old)
        self.assertEqual(evidence["status"], "stale")
        self.assertIn("reason", evidence)
        self.assertEqual(evidence["fetched_at"], 10)

    def test_incomplete_rollback_or_missing_isin_cannot_reset_the_clock(self):
        from datetime import datetime
        now=datetime.fromisoformat("2026-12-22T13:00:00+08:00").timestamp()
        rows = exchange_rows("HKEX")
        for item in rows:
            item["directory_as_of"]="2026-12-22"
        index = market.ExchangeIndex("HKEX")
        old, source = index.lookup("00700",{},lambda _:rows,now,30,1)
        self.assertEqual(source.get("as_of"),"2026-12-22")
        for idx,kind in enumerate(("missing","rollback","partial","unpaired","future")):
            new=deepcopy(rows)
            if kind=="missing":
                next(r for r in new if r["code"]=="00700")["attributes"].pop("isin")
            elif kind=="unpaired":
                next(r for r in new if r["code"]=="01211")["attributes"].pop("rmb_counter")
            else:
                for r in new:
                    if kind=="partial": r["supplement_unavailable"]=True
                    else: r["directory_as_of"]="2026-12-21" if kind=="rollback" else "2026-12-24"
            result, source = index.lookup("00700",{},lambda _:new,now+31+idx*3,30,1)
            self.assertEqual(source["status"],"stale",kind)
            self.assertEqual(source["fetched_at"],now)
            self.assertEqual(result,old)
        for r in rows: r["directory_as_of"]="2025-01-01"
        index.clear()
        self.assertEqual(index.lookup("00700",{},lambda _:rows,now,30,1)[1]["status"],"unavailable")

    def test_partial_hk_supplement_does_not_certify_a_chinese_name_directory(self):
        from huohuo.research_entities.listing_supplements import chinese_names
        fields = ["股份代號", "股份名稱", "分類", "次分類", "交易貨幣", "國際證券號碼 (ISIN)"]
        rows=exchange_rows("HKEX")
        for r in rows:
            r["directory_as_of"]="2026-12-22"
            r["attributes"]["board"]="Main Board"
        with self.assertRaises(ValueError):
            chinese_names(rows,hk_file([["00700","騰訊控股","股本","股本證券(主板)","HKD","KYG875721634"]],headers=fields))

    def test_truncated_bse_mapping_cannot_prove_original_issue_by_absence(self):
        from huohuo.research_entities.listing_supplements import bse_aliases
        rows=[dict(code="920012",name="另一个样本",attributes={"listing_date":"2024-09-01"})]
        pairs=[(old,new) for new,(old,_) in market.BSE_CODES.items()]+[
            (str(430000+i),str(921000+i)) for i in range(215)]
        head="<tr><td>序号</td><td>证券简称</td><td>上市日期</td><td>旧代码</td><td>新代码</td></tr>"
        table=head+"".join(f"<tr><td>{i}</td><td>样本</td><td>2024/1/1</td><td>{a}</td><td>{b}</td></tr>"
                          for i,(a,b) in enumerate(pairs,1))
        with self.assertRaises(ValueError):
            bse_aliases(rows,table.encode(),complete=True)
