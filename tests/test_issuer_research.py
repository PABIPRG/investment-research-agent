"""An issuer connection never authorizes pricing or trading a second listing."""
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.research_entities.research_scope import research_scope
from test_listed_disclosures import cn_item, hk_items, notice, payload
from test_listed_prices import rule
from test_listed_research import ListedCase


def index(url, *args, **kw):
    hk = "hke_stock" in url
    pairs = ([("01088","中国神华","orgS"),("01211","比亚迪股份","orgB"),("00285","比亚迪电子","orgE"),
              ("00700","腾讯控股","orgT")] if hk else
             [("601088","中国神华","orgS"),("002594","比亚迪","orgB"),("600519","贵州茅台","orgM")])
    return {"stockList":[{"code":code,"category":"港股" if hk else "A股","zwjc":name,"orgId":issuer}
                         for code,name,issuer in pairs]}


class IssuerCase(ListedCase):
    def setUp(self):
        super().setUp()
        self.index=self.enterContext(patch("huohuo.data_plane.providers.issuer_directory._read",side_effect=index))
        self.domestic=self.enterContext(patch("huohuo.data_plane.providers.issuer_directory.domestic_listing",
            return_value={"exchange":"SZSE","code":"002594","name":"比亚迪"}))
        self.change("cninfo","issuer",scope={"rules":[rule(m,c) for m in ("CN","HKEX")
                                   for c in ("issuer_directory","announcements")]})
        self.change("directory","listing",scope={"rules":[rule(m,"security_directory") for m in ("CN","HKEX")]})

    def single(self,code):
        with research_scope("primary"):
            return self.choose("看看"+code+"的公告",code)[code]

    def paired(self,code="601088",op="financials_lookup",scope="issuer",key="first",**kw):
        cid=self.single(code)
        with research_scope(scope):
            return self.run_tool(op,cid,key,**kw)


class IssuerResearch(IssuerCase):
    def test_scope_qualifiers_are_not_lookup_terms(self):
        from huohuo.research_entities.stock_list import stock_list_mentions
        for text in ("只看 A 股，帮我看看股票002594、920185，最近有什么变化？",
                     "看看002594和920185的财报", "帮我核对股票002594与920185的公告"):
            self.assertEqual(stock_list_mentions(text), ["002594","920185"],text)

    def test_shenhua_reconciles_exact_period_and_keeps_both_sources(self):
        result=self.paired(periods=1)
        self.assertEqual(result["status"],"ok",result)
        data=result["data"]
        link=data["issuer_review"]
        self.assertEqual(link["status"],"both")
        self.assertEqual(link["relationship"]["instruments"],["SSE:601088","HKEX:01088"])
        self.assertIn("version",link["relationship"])
        self.assertGreater(link["relationship"]["expires_at"],self.now)
        self.assertEqual({s["market"] for s in result["data_sources"]},{"CN","HKEX"})
        self.assertEqual(len(self.entities.current("local","chat")),1)
        row,=link["comparisons"]
        self.assertEqual(row["parent_profit"]["h_minus_a"],2914000000)
        self.assertEqual(row["parent_profit"]["reason_status"],"unverified")
        self.assertNotIn("维简费",str(data))
        self.assertEqual(link["price_comparison"]["status"],"unknown")
        self.prices.assert_not_called()
        self.assertEqual(self.income.call_count,2)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM entity_confirmations").fetchone()[0],1)

    def test_same_reporting_basis_not_added_twice_and_no_authority_expansion(self):
        a = cn_item("002594",PARENT_NETPROFIT=22344978000)
        h = hk_items("01211",profit=22344978000,ACCOUNT_STANDARD="大陆会计准则")
        self.income.side_effect=[payload([a]),payload(h)]
        report=self.paired("002594",periods=1)
        link=report["data"]["issuer_review"]
        self.assertEqual(link["comparisons"][0]["parent_profit"]["status"],"same")
        self.assertNotIn("44689956000",str(report))
        cid=self.entities.current("local","chat")[0]["confirmation_id"]
        with research_scope("issuer"),self.assertRaises(Invalid):
            self.run_tool("overseas_quote_lookup",cid,"no-h-prices",market="港股",code="01211")
        self.prices.assert_not_called()

    def test_mainland_scope_blocks_hk_for_search_and_tools_even_with_reused_confirmation(self):
        with research_scope("CN"):
            snap=self.entities.resolve("local","chat","只看 A 股，比亚迪最近有什么变化",["比亚迪"])
            self.assertTrue(snap["discussion_subjects"][0]["primary_entity_id"])
            self.assertNotIn("HKEX",[c.args[0] for c in self.exchange.call_args_list])
        cid=self.single("002594")
        with research_scope("CN"):
            self.run_tool("announcement_search",cid,"cn")
        self.assertEqual([v.args[0]["kwargs"]["symbol"] for v in self.disclosures.call_args_list],["002594"])
        self.index.assert_not_called()
        with research_scope("issuer"),self.assertRaises(Invalid):
            self.run_tool("announcement_search",cid,"fake",market="HKEX")
        with research_scope("HKEX"),self.assertRaises(Invalid):
            self.run_tool("announcement_search",cid,"wrong")
        with research_scope("primary"):
            self.run_tool("announcement_search",cid,"no-context")
        self.index.assert_not_called()

    def test_no_foreign_request_when_secondary_grant_is_missing_or_target_expired(self):
        self.change("cninfo","no-hk-notices",scope={"rules":[rule("CN","announcements"),
            rule("CN","issuer_directory"),rule("HKEX","issuer_directory")]})
        result=self.paired("002594","announcement_search")
        self.assertEqual(result["status"],"ok",result)
        self.assertEqual(result["data"]["issuer_review"]["status"],"restricted")
        self.assertEqual(self.disclosures.call_count,1)
        self.index.assert_not_called()
        cid=self.entities.current("local","chat")[0]["confirmation_id"]
        self.now+=3601
        with self.assertRaises(Invalid),research_scope("issuer"):
            self.run_tool("announcement_search",cid,"late")
        self.assertEqual(self.disclosures.call_count,1)

    def test_ambiguous_and_conflicting_issuer_keys_never_trigger_a_second_report(self):
        def ambiguous(url):
            data=index(url)
            if "hke_stock" in url:
                data["stockList"][-1]["orgId"]="orgS"
            return data
        self.index.side_effect=ambiguous
        data=self.paired(periods=1)["data"]
        self.assertEqual(data["issuer_review"]["status"],"unverified")
        self.assertEqual(self.income.call_count,1)
        self.assertEqual(data["records"][0]["parent_profit"],44403000000)

    def test_disclosure_issuer_conflict_is_not_a_second_market_confirmation(self):
        def mismatched(arg):
            row = notice(arg["kwargs"]["symbol"])
            row["公告链接"] += "&orgId=someOtherIssuer"
            return {"records": [row]}
        self.disclosures.side_effect = mismatched
        result = self.paired("002594", "announcement_search")
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["data"]["issuer_review"]["status"], "unverified")
        self.assertEqual(self.disclosures.call_count, 1)
        self.assertEqual(self.index.call_count, 1)

    def test_complement_conflict_never_merges_different_companies(self):
        def notices(arg):
            code = arg["kwargs"]["symbol"]
            row = notice(code)
            row["公告链接"] += "&orgId=" + ("orgB" if code == "002594" else "orgS")
            return {"records": [row]}
        self.disclosures.side_effect = notices
        data = self.paired("002594", "announcement_search")["data"]
        self.assertEqual(data["issuer_review"], {"status": "unverified"})
        self.assertEqual(data["records"][0]["代码"], "002594")
        self.income.side_effect = [payload([cn_item()]), payload(hk_items(ORG_CODE="different"))]
        data = self.paired(key="other-issuer", periods=1)["data"]
        self.assertEqual(data["issuer_review"], {"status": "unverified"})
        self.assertEqual(data["records"][0]["parent_profit"], 44403000000)

    def test_superseded_confirmation_cannot_publish_an_inflight_result(self):
        cid = self.single("002594")
        def replaced(arg):
            self.db.execute("UPDATE entity_confirmations SET active=0 WHERE id=?", (cid,))
            return {"records": [notice("002594", "不应留存的原公告")]}
        self.disclosures.side_effect = replaced
        with research_scope("issuer"):
            result = self.run_tool("announcement_search", cid, "superseded")
        self.assertEqual(result["status"], "unavailable")
        self.assertEqual(result["reason"], "CONFIRMATION_CHANGED")
        self.index.assert_not_called()
        stored, = self.db.execute("SELECT result FROM research_tool_calls").fetchone()
        self.assertNotIn("不应留存", stored)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM data_source_uses WHERE kind='tool'").fetchone()[0], 0)

    def test_no_a_share_for_tencent_or_byd_electronic_and_reverse_lookup_for_rmb_counter(self):
        for code in ("00700","00285"):
            data=self.paired(code,"announcement_search",key=code)["data"]
            self.assertNotEqual(data["issuer_review"]["status"],"both")
        self.assertEqual(self.disclosures.call_count,2)
        data=self.paired("81211","announcement_search",key="rmb")["data"]
        self.assertEqual(data["issuer_review"]["status"],"both")
        self.assertEqual(data["code"],"81211")
        self.assertEqual([v.args[0]["kwargs"]["symbol"] for v in self.disclosures.call_args_list][-2:],
                         ["01211","002594"])

    def test_cross_market_event_retains_originals_and_separate_correction(self):
        def notices(arg):
            code=arg["kwargs"]["symbol"]
            records=[notice(code,"比亚迪股份有限公司关于配售H股的公告" if code=="002594" else "關於配售H股的公告",code+"-1")]
            if code=="01211":
                records.append(notice(code,"關於配售H股的更正公告",code+"-2","2026-10-25 09:00:00"))
            return {"records":records}
        self.disclosures.side_effect=notices
        data=self.paired("002594","announcement_search")["data"]
        events=data["issuer_review"]["events"]
        self.assertEqual(len(events),2)
        self.assertEqual(sorted(len(e["references"]) for e in events),[1,2])
        self.assertIn("correction",[e["stage"] for e in events])
        self.assertEqual(events[0]["revision"]["status"], "unverified")
        self.assertEqual(events[0]["revision"]["candidate_event_id"], events[1]["event_id"])
        self.assertNotIn("2914000000",str(data))
        self.assertNotIn("comparisons",data["issuer_review"])

    def test_event_ids_do_not_depend_on_order_and_revisions_need_a_source_reference(self):
        from huohuo.research_entities.issuer_comparison import disclosure_events
        link = {"issuer_id": "cninfo:orgB"}
        base = notice("002594", "关于配售H股的公告", "a1")
        hk = notice("01211", "Placing of H shares", "h1")
        other = notice("01211", "Placing of H shares", "h2") | {"terms": {"shares": 100}}
        revised = notice("01211", "關於配售H股的更正公告", "h3", "2026-10-26 09:00:00")
        revised["corrects_announcement_id"] = "h1"
        filings = [hk, other, revised, hk]
        result = disclosure_events([base], filings, link, [])
        self.assertEqual(result, disclosure_events([base], list(reversed(filings)), link, []))
        self.assertEqual(len(result), 3)
        event, = [item for item in result if len(item["references"]) == 2]
        self.assertEqual(result[0]["revision"], {"status": "verified", "corrects_event_id": event["event_id"]})
        revised["corrects_announcement_id"] = "missing"
        changed = disclosure_events([base], filings, link, [])
        self.assertEqual(changed[0]["revision"], {"status": "unverified"})

    def test_grant_revocation_and_optional_side_timeout(self):
        def notices(arg):
            if arg["kwargs"]["market"]=="港股":
                raise TimeoutError()
            return {"records":[notice("002594")]}
        self.disclosures.side_effect=notices
        cid=self.single("002594")
        with research_scope("issuer"):
            result=self.run_tool("announcement_search",cid,"one")
            self.assertEqual(result["status"],"ok",result)
            self.assertEqual(result["data"]["issuer_review"]["status"],"unavailable")
            self.assertEqual(result["data"]["records"][0]["代码"],"002594")
            self.change("cninfo","stop-cninfo",enabled=False)
            self.assertEqual(self.run_tool("announcement_search",cid,"one")["status"],"unavailable")
        self.assertEqual(self.disclosures.call_count,2)

    def test_securities_scope_alone_does_not_grant_issuer_directory(self):
        self.change("cninfo","only-filings",scope={"rules":[rule(m,"announcements") for m in ("CN","HKEX")]})
        result=self.paired("002594","announcement_search")
        self.assertEqual(result["data"]["issuer_review"]["status"],"restricted")
        self.index.assert_not_called()
        self.assertEqual(self.disclosures.call_count,1)
        coverage=self.reg.connections.get("local","cninfo")
        from huohuo.data_plane.verification import coverage as samples
        cross=[(s["market"],s["sample"]) for s in samples(self.reg.connections,coverage)
               if s["capability"]=="issuer_directory"]
        self.assertEqual(cross,[("CN","600519"),("HKEX","00700")])

    def test_primary_results_before_optional_comparison_and_no_duplicate_reads(self):
        calls=[]
        def data(url,params):
            code=params["filter"].split('"')[1].partition('.')[0]
            calls.append(code)
            return self.statements(url,params)
        self.income.side_effect=data
        ids=self.choose("看看股票601088、920185、01088")
        with research_scope("issuer"):
            result=self.bridge.run("local","chat","batch","research_batch",dict(
                confirmation_ids=[ids[x] for x in ("601088","920185","01088")],
                periods=1,queries=["financials_lookup"]))
        self.assertEqual(calls,["601088","920185","01088"])
        first,second,third=result["data"]["records"]
        self.assertEqual([r["status"] for r in (first,second,third)],["ok"]*3)
        self.assertEqual(first["connection_id"],"akshare")
        self.assertEqual(first["issuer_review"]["comparisons"][0]["parent_profit"]["h_minus_a"],2914000000)
        self.assertEqual(first["issuer_review"]["status"],"both")
        self.assertNotIn("issuer_review",second)
        self.assertIn("issuer_review",third)

    def test_optional_query_cannot_spend_time_reserved_for_primary_or_reuse_late_quotes(self):
        elapsed=[100.]
        self.gateway.clock=lambda:elapsed[0]
        def notices(arg):
            code=arg["kwargs"]["symbol"]
            if code=="01211":
                elapsed[0]+=32
            return {"records":[notice(code)]}
        self.disclosures.side_effect=notices
        result=self.paired("002594","announcement_search")
        self.assertEqual(result["status"],"ok",result)
        self.assertEqual(result["data"]["issuer_review"]["status"],"unavailable")
        self.assertEqual(result["data"]["records"][0]["代码"],"002594")
        self.assertFalse(any(r["market"]=="HKEX" and r["capability"]=="announcements" for r in result["data_sources"]))

    def test_listing_check_expires_with_the_index_not_the_later_cninfo_query(self):
        from huohuo.research_entities import security_search
        real=security_search.hk_listing
        def near_expiry(code):
            return {**real(code),"listing_checked_at":self.now-3596}
        with patch.object(security_search,"hk_listing",side_effect=near_expiry):
            data=self.paired(periods=1)["data"]
        self.assertEqual(data["issuer_review"]["relationship"]["expires_at"],self.now+4)
        with patch.object(security_search,"hk_listing",side_effect=lambda c:{**real(c),"listing_checked_at":self.now-3600}):
            result=self.paired(key="old",periods=1)
        self.assertEqual(result["data"]["issuer_review"]["status"],"unverified")
        self.assertEqual(self.income.call_count,3)
