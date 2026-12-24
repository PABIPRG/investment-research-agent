"""Exercise damaged dependencies, not just corruption of the visible result."""
from huohuo.contracts import Invalid
from huohuo.data_plane import DataGateway
from test_source_connections import SourceCase
from test_source_gateway import Synthetic, daily
from test_source_delivery import RIGHTS


class Dependencies(SourceCase):
    def setUp(self):
        super().setUp()
        self.gateway = DataGateway(self.reg)
        self.ledger = self.gateway.ledger
        for cid in ("baostock","sina_tencent"):
            self.change(cid,cid,scope={"rights":RIGHTS})
            Synthetic(self.reg,cid)
        self.a,self.b = [self.gateway.fetch(daily(connection_ids=(cid,))).provenance
                         for cid in ("baostock","sina_tencent")]
        self.result = {"count":2}

    def bind(self, inputs, name="mixed"):
        with self.store.transaction():
            self.ledger.bind("local","chat","tool",name,inputs,self.result,role="calculation",
                             fields=["close"],formula="mean.close.v1")

    def read(self):
        return self.ledger.check("local","tool","mixed",("report",),session="chat",result=self.result)

    def test_missing_member_or_metadata_rewrite_never_becomes_a_single_source_answer(self):
        self.bind([self.a,self.b])
        self.bind([self.b,self.a,self.a])
        self.assertEqual(len(self.read()),2)
        for statement in ("DELETE FROM data_source_uses", "UPDATE data_source_uses SET role='value'",
                          "UPDATE data_source_uses SET fields_json='[\"volume\"]'",
                          "UPDATE data_source_uses SET formula='mean.volume.v1'",
                          "UPDATE data_source_uses SET connection_id='sina_tencent'"):
            with self.subTest(statement=statement),self.assertRaises(Invalid):
                with self.store.transaction():
                    self.db.execute(statement+" WHERE connection_id='baostock'")
                    self.read()
        with self.assertRaises(Invalid),self.store.transaction():
            self.db.execute("UPDATE data_source_uses SET reference_json=(SELECT reference_json FROM "
                            "data_source_uses WHERE connection_id='sina_tencent') WHERE connection_id='baostock'")
            self.read()

    def test_cannot_rebind_an_existing_result_or_hide_its_missing_inputs(self):
        self.bind([self.a])
        with self.assertRaises(Invalid):
            self.bind([self.b])
        self.bind([self.b],"second")
        with self.store.transaction():
            self.db.execute("DELETE FROM data_source_uses WHERE object_id='mixed'")
        with self.assertRaises(Invalid):
            self.bind([self.a])
        with self.assertRaises(Invalid):
            self.ledger.delivery_ids("local","chat",["second"],"model_analysis")
        self.assertEqual(self.ledger.contexts("other","chat"),[])

    def test_actual_inputs_are_bound_as_one_result_and_projected_by_use(self):
        deps = [(self.a,"filter",("volume",),"universe.v1"),
                (self.b,"calculation",("close",),"mean.close.v1")]
        with self.store.transaction():
            self.ledger.bind_inputs("local","chat","tool","mixed",deps,self.result)
        self.assertEqual(len(self.read()),2)
        self.assertEqual(self.ledger.affected("local","baostock",["volume"]),[("tool","mixed")])
        self.assertEqual(self.ledger.affected("local","sina_tencent",["volume"]),[])
        self.assertEqual({(r["role"],r["formula"]) for r in self.ledger.rows("local","tool","mixed")},
                         {("filter","universe.v1"),("calculation","mean.close.v1")})
        self.change("baostock","revoke",enabled=False)
        with self.assertRaises(Invalid):
            self.read()

    def test_failing_to_save_dependency_header_rolls_back_whole_use(self):
        self.db.execute("""CREATE TEMP TRIGGER stop_seal BEFORE INSERT ON data_source_use_sets
                           BEGIN SELECT RAISE(ABORT,'test interrupted'); END""")
        import sqlite3
        from huohuo.research_partner.errors import InvalidRequest
        with self.assertRaises(InvalidRequest) as failure:
            self.bind([self.a,self.b])
        self.assertIsInstance(failure.exception.__cause__, sqlite3.IntegrityError)
        self.assertIsNone(self.db.execute("SELECT 1 FROM data_source_uses").fetchone())
        self.db.execute("DROP TRIGGER stop_seal")
        self.bind([self.a,self.b])
        self.bind([self.a,self.b])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM data_source_use_sets").fetchone()[0],1)
        self.assertEqual(len(self.read()),2)
