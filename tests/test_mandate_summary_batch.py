"""The overview may share reads within one page, never state across requests."""
from unittest.mock import patch
from uuid import uuid4

from test_agreed_execution import CheckFixture
import test_position_risk_inheritance as positions


class SummaryBatchTests(CheckFixture):
    def read_page(self, cursor=None):
        reads = 0
        def count(sql):
            nonlocal reads
            if sql.lstrip().upper().startswith(("SELECT", "WITH")):
                reads += 1

        self.db.set_trace_callback(count)
        try:
            page = self.core.list("owner", summary=True, cursor=cursor)
        finally:
            self.db.set_trace_callback(None)
        for item in page["items"]:
            mid = item["mandate"]["mandate_id"]
            with self.subTest(mid=mid):
                self.assertEqual(item, self.core.get("owner", mid, summary=True))
        return page, reads

    def test_single_and_full_pages_use_a_bounded_number_of_queries(self):
        self.create()
        first, single_reads = self.read_page()
        self.assertEqual(len(first["items"]), 1)
        for i in range(50):
            self.create(f"不同委托 {i}")
        page, full_reads = self.read_page()
        self.assertEqual(len(page["items"]), 50)
        self.assertLessEqual(full_reads, 20)
        self.assertEqual(single_reads, full_reads)
        tail, tail_reads = self.read_page(page["next_cursor"])
        self.assertEqual(len(tail["items"]), 1)
        self.assertEqual(tail_reads, single_reads)
        self.assertIsNone(tail["next_cursor"])
        self.assertFalse(self.core.list("other", summary=True)["items"])
        with patch.object(self.core, "instance", "different"):
            self.assertFalse(self.core.list("owner", summary=True)["items"])

    def test_price_targets_share_holdings_and_consumption_reads(self):
        fixture = positions.PositionRiskInheritanceTest()
        fixture.inv = self.core.investment
        fixture.holding(85)
        fixture.save_global()
        page, reads = self.read_page()
        self.assertEqual({r['position_risk']['kind'] for r in page['items']}, {'stop_loss', 'take_profit'})
        self.assertLessEqual(reads, 20)
        fixture.holding(92, quantity=0)
        page, _ = self.read_page()
        self.assertTrue(all(r['position_risk']['reason'] for r in page['items']))

    def test_shared_settings_are_reused_only_during_the_same_read(self):
        first = self.create("第一个条件")
        self.bind(first, self.a)
        _, single_reads = self.read_page()
        second = self.create("第二个条件")
        self.bind(second, self.a)
        page, reads = self.read_page()
        self.assertEqual(single_reads, reads)
        self.assertTrue(all(i["source_agreement"]["status"] == "ready" for i in page["items"]))
        self.update(self.a, enabled=False)
        page, _ = self.read_page()
        self.assertTrue(all(i["source_agreement"]["status"] != "ready" for i in page["items"]))

    def test_changes_to_bindings_history_and_generations_are_visible_on_next_read(self):
        mid, plain = self.create(), self.create("未绑定")
        self.bind(mid, self.a)
        self.discover(95.72)
        self.complete(self.claim())
        self.discover(101.25)
        self.complete(self.claim())
        page, _ = self.read_page()
        items = {i["mandate"]["mandate_id"]: i for i in page["items"]}
        self.assertEqual(items[mid]["counts"]["research"], 2)
        self.assertEqual(items[plain]["counts"]["evidence"], 0)
        self.assertEqual(items[mid]["source_agreement"]["status"], "ready")
        self.assertEqual(items[plain]["source_agreement"]["status"], "waiting_for_binding")
        self.update(self.a, enabled=False)
        page, _ = self.read_page()
        self.assertNotIn("95.72", str(page))
        self.assertNotIn("101.25", str(page))
        for action in ("pause", "end"):
            current = self.core.get("owner", mid, summary=True)
            self.core.command("owner", mid, action, dict(request_key=uuid4().hex,
                expected_revision=current["mandate"]["current_revision"],
                expected_generation=current["generation"]))
            self.read_page()
