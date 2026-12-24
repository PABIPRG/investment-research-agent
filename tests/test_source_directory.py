"""Real directory gateway, controlled identity indexes. No calls after disabling an input."""
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.data_plane import DataGateway
from huohuo.data_plane.providers.directory import DirectoryAccess, DirectoryProvider
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_entities import security_search as search
from huohuo.research_entities.research_scope import research_scope
from huohuo.research_entities.resolution import directory, resolve
from test_batch_stock_confirmation import exchange_rows
from test_source_connections import SourceCase


class SourceDirectoryTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.reg.register(DirectoryProvider())
        self.gateway = DataGateway(self.reg)
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        self.enterContext(patch.object(search,"suggest",return_value=[]))
        self.exchange = self.enterContext(patch.object(search,"load_exchange_catalog",side_effect=exchange_rows))
        self.funds = self.enterContext(patch.object(search,"load_fund_catalog",
            return_value=[{"基金代码":"001028","基金简称":"示例基金"}]))
        self.stocks = self.enterContext(patch.object(search,"load_catalog",
            return_value=[{"code":"600519","name":"示例股票"}]))

    def lookup(self,query,principal="local"):
        return search.search(query,gateway=self.gateway,principal=principal)["candidates"]

    def test_single_blocked_symbol_can_explain_setup_but_cannot_be_confirmed(self):
        repo = Repository(self.path.with_name("lookup.sqlite"), clock=lambda: self.now)
        core = Mandates(repo, "lookup")
        self.addCleanup(core.store.close)
        entities = core.entities
        entities.directory_gateway = self.gateway
        self.command("upstream","stop-single",upstream="mainland",enabled=False,expected_revision=0)
        with research_scope("issuer",catalog_only=True):
            result = entities.resolve("local","chat","看看股票600519的财报",["600519"])
            args = ("local","chat",result["snapshot_id"],result["version"])
            snap = entities.snapshot(*args)
            subject = snap["discussion_subjects"][0]
            self.assertEqual(subject["directory_issues"],[{"upstream":"mainland","reason":"upstream_disabled"}])
            self.assertEqual(subject["candidates"],[])
            with self.assertRaises(Invalid):
                entities.confirm(*args,{subject["subject_id"]:"SEC:CN:A:600519"},"made-up")
            with self.assertRaises(Invalid):
                entities.snapshot("local","different",*args[2:])
            self.assertEqual(entities.current("local","chat"),[])
            self.now += 3601
            with self.assertRaises(Invalid):
                entities.snapshot(*args)
        search.suggest.assert_not_called()
        self.stocks.assert_not_called()

    def test_catalog_setup_hint_belongs_only_to_the_blocked_mention(self):
        self.command("upstream","stop-cn",upstream="mainland",enabled=False,expected_revision=0)
        names = ["600519", "00700"]
        query = "帮我对比一下股票600519、00700的财报"
        with research_scope("issuer",catalog_only=True):
            catalog = directory(query,names,gateway=self.gateway,principal="local")
            first, second = resolve(query,catalog,mention_texts=names)["discussion_subjects"]
            self.assertEqual(first["directory_issues"], [{"upstream":"mainland","reason":"upstream_disabled"}])
            self.assertNotIn("directory_issues",second)
            self.assertTrue(second["candidates"])
            self.assertNotIn("directory_issues",search.search("001028",gateway=self.gateway,principal="local"))
        self.stocks.assert_not_called()
        search.suggest.assert_not_called()
        self.command("upstream","start-cn",upstream="mainland",enabled=True,expected_revision=1)
        with research_scope("CN",catalog_only=True):
            self.stocks.side_effect = TimeoutError
            result = search.search("600519",gateway=self.gateway,principal="local")
            self.assertEqual(result["status"], "unavailable")
            self.assertNotIn("directory_issues",result)

    def test_disabled_stock_directory_cannot_turn_a_chat_lookup_into_no_match(self):
        self.command("upstream","stop-stocks",upstream="mainland",enabled=False,expected_revision=0)
        with research_scope("SSE+SZSE",catalog_only=True):
            for query in ("600519","示例股票"):
                result=search.search(query,gateway=self.gateway,principal="local")
                self.assertEqual(result["status"],"unavailable")
                self.assertNotEqual(result["coverage"],"complete")
                self.assertFalse(result["usable_for_confirmation"])
        self.exchange.assert_not_called()
        # The synthetic off-exchange fund is excluded by an SSE/SZSE-only instruction.
        with research_scope("primary",catalog_only=True):
            fund=search.search("001028",gateway=self.gateway,principal="local")
            self.assertEqual((fund["status"],fund["coverage"]),("ok","partial"))
            self.assertEqual(fund["candidates"][0]["code"],"001028")
        self.stocks.assert_not_called()
        search.suggest.assert_not_called()
        self.command("upstream","resume-stocks",upstream="mainland",enabled=True,expected_revision=1)
        with research_scope("SSE+SZSE",catalog_only=True):
            self.assertEqual(self.lookup("示例股票")[0]["code"],"600519")
            self.assertEqual(search.search("600777",gateway=self.gateway,principal="local")["status"],"empty")

    def test_disabled_fund_directory_is_not_an_empty_fund_catalog(self):
        self.command("upstream","stop-funds",upstream="eastmoney",enabled=False,expected_revision=0)
        with research_scope("CN",catalog_only=True):
            result=search.search("001028",gateway=self.gateway,principal="local")
            self.assertEqual(result["status"],"unavailable")
            self.assertEqual(self.lookup("600519")[0]["code"],"600519")
        self.funds.assert_not_called()

    def test_cannot_reuse_another_accounts_exchange_index_or_revoked_listing(self):
        self.assertTrue(self.lookup("00700"))
        self.assertTrue(self.lookup("00700"))
        self.exchange.assert_called_once()
        self.exchange.side_effect=TimeoutError()
        self.assertFalse(self.lookup("00700","other"))
        self.assertEqual(self.exchange.call_count,2)
        self.command("upstream","stop",upstream="hkex",enabled=False,expected_revision=0)
        self.assertFalse(self.lookup("00700"))
        self.assertEqual(self.exchange.call_count,2)
        self.command("upstream","resume",upstream="hkex",enabled=True,expected_revision=1)
        self.assertFalse(self.lookup("00700"))
        self.assertEqual(self.exchange.call_count,3)

    def test_fund_and_stock_indexes_are_bound_to_the_current_access(self):
        self.assertTrue(self.lookup("示例股票"))
        self.assertTrue(self.lookup("示例基金"))
        self.assertEqual((self.stocks.call_count,self.funds.call_count),(1,1))
        self.stocks.side_effect=self.funds.side_effect=TimeoutError()
        self.assertFalse(self.lookup("示例股票","another"))
        self.assertFalse(self.lookup("示例基金","another"))
        self.change("directory","pause",enabled=False)
        with search.identity_context(self.gateway,"local"):
            self.assertIsNone(search.cached_name("600519"))
        access=DirectoryAccess(self.gateway,"local")
        self.assertFalse(search.fund_catalog(access=access)["rows"])
        self.assertEqual(self.funds.call_count,2)
