"""Per-exchange provider and adoption checks. No external calls."""
from datetime import datetime
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.data_plane import DataGateway, DataRequest, SinaTencentProvider
from huohuo.data_plane.contracts import ProviderUnavailableError
from huohuo.data_plane.verification import verify
from test_source_connections import SourceCase

RIGHTS = {key:"allow" for key in ("query","local","verify","test","batch","model","evidence","session","compute","derived")}


def rule(market, capability, **rights):
    return {"market":market, "capability":capability, "rights":rights or RIGHTS}


def quote(code, stamp, price=27, currency=None):
    hk = len(code) == 5
    values = [""] * 87
    values[:5] = ["100" if hk else "62", "合成证券", code, str(price), "26"]
    values[30] = stamp
    values[75 if hk else 82] = currency or ("HKD" if hk and code.startswith("0") else "CNY")
    return values


def block(symbol, rows, stamp=None, currency=None):
    q = quote(symbol[2:], stamp or ("2026/12/22 16:08:01" if symbol.startswith("hk") else "20261222153000"),
              float(rows[-1][2]) if rows else 27, currency)
    return {"code":0,"data":{symbol:{"day":rows,"qt":{symbol:q}}}}


def bar(day, close="27"):
    return [day,"26.5",close,"28","25","125"]


class ListedPrices(SourceCase):
    def setUp(self):
        super().setUp()
        self.reg.register(SinaTencentProvider())
        self.gateway = DataGateway(self.reg)
        self.change("sina_tencent","allow-listed",scope={"rules":[rule(m,c) for m in ("BSE","HKEX")
                                                for c in ("quote_snapshot","daily_ohlcv")]})
        self.reader = self.enterContext(patch("huohuo.data_plane.providers.listed_prices._read"))

    def daily(self, code, start, end, **flags):
        hk = len(code)==5
        request = DataRequest("daily_ohlcv", code, market="HKEX" if hk else "BSE",
                              asset_class="hk_stock" if hk else "a_share", start_date=start, end_date=end,
                              principal="local", **flags)
        return self.gateway.fetch(request)

    def test_current_symbol_spans_the_bse_rename_once_and_rejects_wrong_year(self):
        seed = ["2025-09-29","2025-09-30","2025-10-09"]
        self.reader.return_value = block("bj920799", [bar(x) for x in seed])
        r = self.daily("920799",seed[1],seed[-1])
        self.assertEqual([x["date"] for x in r.records],seed[1:])
        self.assertEqual(r.provenance["upstream"], "tencent")
        self.assertTrue(r.coverage["complete"])
        self.reader.assert_called_once()
        self.reader.return_value = block("bj920799",[bar("2020-04-29")])
        with self.assertRaises(ProviderUnavailableError):
            self.daily("920799",seed[1],seed[-1])
        self.reader.return_value = block("bj920799",[bar(seed[1]),bar(seed[1])])
        with self.assertRaises(ProviderUnavailableError):
            self.daily("920799",seed[1],seed[-1])

    def test_hk_counters_independent_and_no_unverified_ohlc_or_volume(self):
        day="2026-12-18"
        for code,currency in (("01211","HKD"),("81211","CNY")):
            self.reader.return_value=block("hk"+code,[bar(day, "28.5")])
            r=self.daily(code,day,day)
            self.assertEqual((r.records[0]["close"],r.currency,r.records[0]["instrument_key"]),
                             (28.5,currency,"HKEX:"+code))
            self.assertIsNone(r.records[0].get("high"))
            self.assertIsNone(r.records[0].get("volume"))
            self.assertFalse(r.volume_verified)
            self.assertTrue(r.warnings)
            with self.assertRaises(ProviderUnavailableError):
                self.daily(code,day,day,requires_volume_verified=True)
        self.reader.return_value=block("hk81211",[bar(day)],currency="HKD")
        with self.assertRaises(ProviderUnavailableError):
            self.daily("81211",day,day)

    def test_revision_lookup_separates_the_two_hk_counters_and_bse(self):
        from huohuo.data_plane.agreements import command
        day="2026-12-18"
        for prefix,code in (("hk","01211"),("hk","81211"),("bj","920799")):
            self.reader.return_value=block(prefix+code,[bar(day)])
            response=self.daily(code,day,day)
            with self.store.transaction():
                self.gateway.ledger.bind("local","history","tool",code,[response.provenance],
                                         {"value":"close"},fields=("close",))
        def find(market,code,field="close"):
            out=command(self.reg,"local",dict(action="revision",connection_id="sina_tencent",
                market=market,symbol=code,trade_date=day,field=field))
            self.assertFalse(out["incomplete"])
            return [(r["id"],r["status"]) for r in out["items"]]
        for market,code in (("HKEX","01211"),("HKEX","81211"),("BSE","920799")):
            self.assertEqual(find(market,code),[(code,"used")])
            self.assertEqual(find(market,code,"volume"),[])
        self.assertEqual(find("CN","920799"),[])
        self.assertEqual(self.reader.call_count,3)
        self.reader.return_value=block("bj920185",[bar(day,"28.5")])
        with self.assertRaises(ProviderUnavailableError):
            self.daily("920185",day,day)

    def test_enterprise_cannot_borrow_personal_hong_kong_history_or_export_its_evidence(self):
        day = "2026-12-18"
        profile = "enterprise:research"
        self.create("cn-only", profile, "sina_tencent", scope={"rules": [rule("CN", "daily_ohlcv")]})
        self.reader.return_value = block("hk01211", [bar(day)])
        with self.gateway.execution() as run:
            self.assertEqual(self.daily("01211", day, day).currency, "HKD")
            self.gateway.ledger.authorize("local", run.sources, ("query", "local"))
            for actions in (("query", "local"), ("query", "batch"), ("model", "session"), ("raw_export",)):
                with self.subTest(actions=actions), self.assertRaises(Invalid):
                    self.gateway.ledger.authorize("local", run.sources, actions, profile=profile)
            with self.assertRaises(ProviderUnavailableError):
                self.daily("01211", day, day, profile=profile)
        with self.assertRaises(ProviderUnavailableError):
            self.daily("01211", day, day, profile=profile)
        self.assertEqual(self.reader.call_count, 1)

    def test_complete_hk_day_requires_close_auction_delay_and_evidence(self):
        for day, hour in (("2026-12-22",16), ("2026-12-24",12)):
            for minute,stamp,expected in [(6,8,False),(13,8,False),(35,0,False),(35,8,True)]:
                with self.subTest(day=day,minute=minute,stamp=stamp):
                    self.now=datetime.fromisoformat(f"{day}T{hour}:{minute:02}:30+08:00").timestamp()
                    seen = f"{day.replace('-', '/')} {hour}:{stamp:02}:30"
                    self.reader.return_value=block("hk00700",[bar(day)],seen)
                    result=self.daily("00700",day,day)
                    self.assertIs(result.coverage["complete"],expected)
                    self.assertEqual(result.records[0]["session_complete"],expected)
            self.reader.return_value=block("hk00700",[bar(day)],"2026/12/21 16:08:34")
            self.assertFalse(self.daily("00700",day,day).coverage["complete"])

    def test_midnight_does_not_certify_an_old_or_unconfirmed_closing_quote(self):
        self.now = datetime.fromisoformat("2026-12-25T00:01:00+08:00").timestamp()
        day = "2026-12-24"
        for stamp, complete in (("2026/12/23 16:08:30", False), ("2026/12/24 12:00:00", False),
                                ("2026/12/24 12:09:35", True)):
            self.reader.return_value = block("hk00700", [bar(day)], stamp)
            result = self.daily("00700", day, day)
            self.assertIs(result.coverage["complete"], complete)

    def test_reference_quote_checks_wire_counter_currency_and_market_scope(self):
        def snapshot():
            return self.gateway.fetch(DataRequest("quote_snapshot","81211",asset_class="hk_stock",
                                                market="HKEX",principal="local"))
        self.reader.return_value = 'v_hk81211="'+"~".join(quote("81211","2026/12/22 16:08:01"))+'";'
        result=snapshot()
        self.assertEqual(result.records[0]["price_type"],"reference")
        self.assertEqual(result.records[0]["currency"],"CNY")
        self.assertIn("16:08:01",result.records[0]["as_of"])
        self.reader.return_value = 'v_hk01211="'+"~".join(quote("01211","2026/12/22 16:08:01"))+'";'
        with self.assertRaises(ProviderUnavailableError):
            snapshot()
        self.change("sina_tencent","only-cn",scope={"rights":RIGHTS})
        self.reader.reset_mock()
        self.reader.return_value = 'v_hk81211="'+"~".join(quote("81211","2026/12/22 16:08:01"))+'";'
        self.assertEqual(snapshot().records[0]["currency"], "CNY")
        self.assertEqual(
            self.catalog.get("local", "sina_tencent").decide(
                DataRequest("quote_snapshot", "81211", asset_class="hk_stock", market="HKEX",
                            actions=("query", "model", "session", "evidence"), principal="local"),
                "tencent", self.now),
            "unknown")

    def test_verification_uses_the_selected_market_and_only_the_expected_supplier(self):
        self.reader.return_value = 'v_bj920185="'+"~".join(quote("920185","20261222152500"))+'";'
        c = next(c for c in self.catalog.view("local")["connections"] if c["connection_id"]=="sina_tencent")
        entry = next(e for e in c["coverage"] if e["market"]=="BSE" and e["capability"]=="quote_snapshot")
        self.assertEqual(entry["upstream"],"tencent")
        self.assertIn("920185",entry["sample"])
        self.reader.assert_not_called()
        body = {k:entry[k] for k in ("market","capability","upstream","sample_id")}
        result=verify(self.gateway,"local",dict(action="verify",request_id="sample-1",
                      connection_id="sina_tencent", expected_revision=c["revision"], **body))
        self.assertEqual(result["status"],"verified")
        self.reader.assert_called_once()
