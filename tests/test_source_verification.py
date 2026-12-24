from unittest.mock import Mock

from huohuo.contracts import Invalid, canonical
from huohuo.data_plane import DataGateway, SinaTencentProvider
from huohuo.data_plane.verification import verify
from huohuo.execution import Conflict
from test_source_connections import SourceCase


class VerificationTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.reader = Mock(return_value=[dict(source="sina", code="600519", price=25, raw="private-marker")])
        self.reg.register(SinaTencentProvider(quote_reader=self.reader))
        self.gateway = DataGateway(self.reg)

    def sample(self, key="test"):
        account = next(c for c in self.catalog.view("local")["connections"] if c["adapter_id"] == "sina_tencent")
        item = next(x for x in account["coverage"] if x["capability"]=="quote_snapshot")
        return dict(action="verify",request_id=key,connection_id=account["connection_id"],
                    expected_revision=account["revision"],capability="quote_snapshot",upstream="sina",
                    market="CN",sample_id=item["sample_id"])

    def test_explicit_sample_and_receipt(self):
        body = self.sample()
        self.reader.assert_not_called()
        self.assertRaises(Invalid,verify,self.gateway,"local",dict(body, params={"code":"other"}))
        self.reader.assert_not_called()
        result = verify(self.gateway,"local",body)
        self.assertEqual(result["status"],"verified")
        self.assertEqual(result,verify(self.gateway,"local",body))
        self.reader.assert_called_once()
        self.assertIn("600519",str(self.reader.call_args))
        self.assertNotIn("private-marker",canonical(self.catalog.view("local")))
        self.assertNotIn("private-marker",canonical(result))
        self.assertEqual(self.catalog.get("local","sina_tencent").rights("CN","quote_snapshot","sina")["model"],"unknown")
        self.change("sina_tencent","disable",enabled=False)
        self.assertRaises(Conflict,verify,self.gateway,"local",dict(body, request_id="again"))
        self.assertRaises(Invalid,verify,self.gateway,"local",self.sample("disabled"))
        self.reader.assert_called_once()

    def test_stale_sample_and_revocation_during_probe(self):
        body = self.sample()
        self.command("upstream","pause",upstream="sina",enabled=False,expected_revision=0)
        self.command("upstream","resume",upstream="sina",enabled=True,expected_revision=1)
        self.assertRaises(Conflict,verify,self.gateway,"local",body)
        self.reader.assert_not_called()
        def late(*a,**kw):
            self.change("sina_tencent","stop",enabled=False)
            return [dict(source="sina", code="600519", price=10)]
        self.reader.side_effect = late
        response = verify(self.gateway,"local",self.sample("late"))
        self.assertEqual(response["status"],"stale")
        self.assertEqual(self.db.execute("select count(*) from data_source_verifications").fetchone()[0],0)

    def test_removal_checks_revisions_and_routes(self):
        cid = self.create("second",adapter="baostock")
        self.command("route","only",market="CN",capability="daily_ohlcv",mode="only",connections=[cid],expected_revision=0)
        rev = self.catalog.get("local",cid).revision
        body = dict(connection_id=cid,expected_revision=rev)
        self.assertRaises(Conflict,self.command,"remove","rm",**body)
        self.command("route","reset",market="CN",capability="daily_ohlcv",mode="auto",connections=[],expected_revision=1)
        receipt=self.command("remove","rm",**body)
        self.assertEqual(receipt,self.command("remove","rm",**body))
        self.assertRaises(Invalid,self.catalog.get,"local",cid)
        self.assertRaises(Invalid,self.command,"remove","root",connection_id="baostock",expected_revision=1)
