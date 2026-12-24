"""Cross-market issuer readers. These fixtures need no API key or network."""
from unittest.mock import Mock, patch

from huohuo.data_plane import AkShareProvider, CninfoProvider, DataGateway, DataRequest
from huohuo.data_plane.cninfo_pages import fetch_disclosures
from huohuo.data_plane.contracts import ProviderUnavailableError
from test_listed_prices import rule
from test_source_connections import SourceCase


def hk_items(code="01088", profit=47317000000, **kw):
    common = dict(SECURITY_CODE=code, SECUCODE=code+".HK", ORG_CODE="10032705", REPORT_DATE="2026-09-30",
                  START_DATE="2026-01-01", FISCAL_YEAR="12-31", ACCOUNT_STANDARD="国际会计准则",
                  CURRENCY_CODE="CNY", CURRENCY="人民币", REPORT_TYPE="三季报")
    common.update(kw)
    return [dict(common, STD_ITEM_CODE=k, ITEM_NAME=title, AMOUNT=v) for k,title,v in (
        ("004001999", "营运收入", 296031000000), ("004025002", "股东应占溢利", profit))]


def cn_item(code="601088", **kw):
    base = dict(SECURITY_CODE=code, SECUCODE=code+(".SH" if code.startswith("6") else ".BJ" if code.startswith("92") else ".SZ"),
                ORG_CODE="10032705", REPORT_DATE="2026-09-30", NOTICE_DATE="2026-10-24",
                REPORT_TYPE_CODE="001", TOTAL_OPERATE_INCOME=296031000000, PARENT_NETPROFIT=44403000000)
    return {**base, **kw}


def payload(rows):
    return {"success":True,"result":{"data":rows,"count":len(rows),"pages":1}}


def notice(code, title="三季报", number="1", day="2026-10-24 08:30:00"):
    return {"代码":code,"公告标题":title,"公告时间":day,"announcementId":number,
            "公告链接":f"https://www.cninfo.com.cn/new/disclosure/detail?stockCode={code}&announcementId={number}"}


class ListedDisclosures(SourceCase):
    def setUp(self):
        super().setUp()
        self.provider = Mock()
        self.reg.register(CninfoProvider(caller=self.provider))
        self.reg.register(AkShareProvider())
        self.gateway = DataGateway(self.reg)
        for key,cap in (("cninfo","announcements"),("akshare","financial_summary")):
            self.change(key,"allow-"+key,scope={"rules":[rule(m,cap) for m in ("CN","HKEX","BSE")]})

    def fetch(self, code, market, financial=True, **kw):
        return self.gateway.fetch(DataRequest("financial_summary" if financial else "announcements", code,
                   market=market, asset_class="hk_stock" if market=="HKEX" else "a_share",
                   upstream="eastmoney" if financial else "cninfo", end_date="2026-12-22",
                   start_date=None if financial else "2026-10-01", **kw))

    def test_disclosure_queries_use_the_selected_market_and_validate_code(self):
        for code, market, label in (("00700","HKEX","港股"),("920185","BSE","沪深京")):
            self.provider.return_value = {"records":[notice(code)]}
            result = self.fetch(code,market,False)
            self.assertEqual(result.provenance["market"],market)
            self.assertEqual(self.provider.call_args.args[0]["kwargs"]["market"],label)
            self.provider.return_value = {"records":[notice("601088")]}
            with self.assertRaises(ProviderUnavailableError):
                self.fetch(code,market,False)
        self.provider.reset_mock()
        with self.assertRaises(ProviderUnavailableError):
            self.fetch("920185","CN",False)
        self.provider.assert_not_called()

    def test_hong_kong_reader_uses_hke_stock_directory_and_hke_column(self):
        with patch("huohuo.data_plane.cninfo_pages.requests.Session") as mocked:
            client = mocked.return_value.__enter__.return_value
            client.get.return_value.json.return_value = {"stockList":[{"code":"00700","orgId":"org"}]}
            client.post.return_value.json.return_value = {"totalAnnouncement":0,"announcements":None}
            self.assertEqual(fetch_disclosures(symbol="00700",market="港股",start_date="20261001",end_date="20261031"),[])
            self.assertTrue(client.get.call_args.args[0].endswith("/hke_stock.json"))
            self.assertEqual(client.post.call_args.kwargs["data"]["column"],"hke")

    def test_statement_currency_is_independent_of_quote_currency_and_has_a_locator(self):
        read = self.enterContext(patch("huohuo.data_plane.providers.statements._read"))
        for symbol, ccy, name in (("00700","CNY","人民币"),("00001","HKD","港元"),("00981","USD","美元")):
            read.return_value = payload(hk_items(symbol,CURRENCY_CODE=ccy,CURRENCY=name))
            response = self.fetch(symbol,"HKEX")
            r, = response.records
            self.assertEqual((r["currency"],response.currency,r["unit"]),(ccy,ccy,"元"))
            self.assertEqual(r["parent_profit"],47317000000)
            self.assertIn("004025002",r["basis"]["parent_profit"])
            self.assertEqual(response.provenance["upstream"],"eastmoney")
        for conflicts in (dict(CURRENCY_CODE=None),dict(CURRENCY_CODE="HKD"),dict(UNIT="万")):
            read.return_value = payload(hk_items(**conflicts))
            response=self.fetch("01088","HKEX")
            self.assertEqual(response.currency,"unknown")
            self.assertFalse(response.records[0]["comparable"])
            self.assertTrue(response.warnings)

    def test_window_gaps_revisions_and_incomplete_feeds(self):
        read = self.enterContext(patch("huohuo.data_plane.providers.statements._read"))
        read.return_value = payload([cn_item("920185")])
        result = self.fetch("920185","BSE",params={"periods":2})
        self.assertEqual(result.raw_meta["missing_periods"],["20260630"])
        self.assertEqual(result.records[0]["accounting_standard"],"中国企业会计准则")
        self.assertIn("920185.BJ",read.call_args.args[1]["filter"])
        for rows in ([cn_item()], [cn_item("920185"),cn_item("920185",PARENT_NETPROFIT=1)],
                     [cn_item("920185",NOTICE_DATE="2027-01-01")]):
            read.return_value = payload(rows)
            with self.assertRaises(ProviderUnavailableError):
                self.fetch("920185","BSE")
        read.return_value = payload(hk_items())
        read.return_value["result"]["pages"]=2
        with self.assertRaises(ProviderUnavailableError):
            self.fetch("01088","HKEX")
