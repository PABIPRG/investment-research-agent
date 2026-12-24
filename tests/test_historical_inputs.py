"""An import can reconstruct public time, never retroactively change local observation time."""
from dataclasses import replace
from datetime import datetime

from huohuo.data_plane import DataGateway, DataRequest, ProviderUnavailableError
from test_source_connections import SourceCase
from test_source_gateway import Synthetic, bar, daily
from test_source_delivery import RIGHTS


class HistoryTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.now = datetime.fromisoformat("2026-06-03T09:30:00+08:00").timestamp()
        self.change("akshare","finance",scope={"rights":RIGHTS})
        self.gateway = DataGateway(self.reg)
        self.original = {"code":"600519","record_id":"Q1","period":"2026-03-31","version":"1",
                         "available_at":"2026-04-28T18:00:00+08:00","value":35}
        self.correction = {**self.original,"version":"2","available_at":"2026-05-06T10:00:00+08:00",
                           "value":38,"replaces":"1"}
        self.rows = [self.original]
        self.provider = Synthetic(self.reg,"akshare",lambda req,c:list(self.rows))
        self.req = DataRequest("financial_summary","600519",connection_ids=("akshare",),
            actions=("query","local","evidence"),as_of="2026-05-01T15:00:00+08:00")

    def test_correction_and_local_first_observation_are_independent(self):
        self.rows = [self.correction,self.original]
        with self.gateway.execution() as run:
            first = run.fetch(self.req)
            self.assertEqual(first.records,[self.original])
            later = run.fetch(replace(self.req,as_of="2026-05-06T02:00:00Z"))
            self.assertEqual(later.records,[self.correction])
            self.assertEqual(len(run.sources),2)
            self.assertNotEqual(first.provenance["request_digest"],later.provenance["request_digest"])
            with self.assertRaises(ProviderUnavailableError):
                run.fetch(replace(self.req,strict_observation=True))
        self.assertEqual(first.provenance["as_of"],self.req.as_of)
        self.assertEqual(first.provenance["fetched_at"],"2026-06-03T01:30:00+00:00")
        self.assertEqual(first.provenance["versions"][0]["first_observed_at"],first.provenance["fetched_at"])
        self.now += 86400
        self.store.close()
        self.open_store()
        self.reg.register(self.provider)
        self.gateway = DataGateway(self.reg)
        strict = replace(self.req,strict_observation=True,as_of="2026-06-03T11:00:00+08:00")
        current = self.gateway.fetch(strict)
        self.assertEqual(current.records,[self.correction])
        self.assertEqual(current.provenance["versions"][0]["first_observed_at"],later.provenance["fetched_at"])
        self.assertNotEqual(current.provenance["fetched_at"],later.provenance["fetched_at"])
        self.rows = [{**self.correction,"value":40,"first_observed_at":"2026-04-28T19:00:00+08:00"}]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(strict)

    def test_unknown_or_missing_original_never_uses_current_value(self):
        self.rows = [self.correction]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.req)
        self.rows = [self.original]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(self.req,as_of="2026-04-10T14:00:00+08:00"))
        self.rows = [dict(self.original,available_at="2026-04-28")]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.req)
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_adoptions").fetchone()[0],0)

    def test_timestamps_must_be_aware_and_publication_precedes_decision_in_any_zone(self):
        # 17:15 in HK is after the 15:00 Shanghai decision even when expressed as 09:15 UTC.
        self.rows = [dict(self.original,available_at="2026-05-01T09:15:00Z")]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.req)
        self.rows = [dict(self.original,source_published_at="2026-05-01T17:15:00+08:00")]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.req)
        calls = len(self.provider.calls)
        for when in ("2026-05-01","2026-05-01T15:00:00","bad"):
            with self.assertRaises(ProviderUnavailableError):
                self.gateway.fetch(replace(self.req,as_of=when))
        self.assertEqual(len(self.provider.calls),calls)

    def test_report_without_evidence_rights_cannot_backfill_a_local_observation(self):
        response = self.gateway.fetch(replace(self.req,actions=("query","local")))
        self.assertEqual(response.records,[self.original])
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_first_seen").fetchone()[0],0)
        self.now += 86400
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(self.req,strict_observation=True,as_of="2026-06-03T15:00:00+08:00"))

    def test_asof_selects_each_session_independently_without_timestamp_downgrade(self):
        self.change("baostock","prices",scope={"rights":RIGHTS})
        req = daily(3,connection_ids=("baostock",),as_of="2025-01-03T15:20:00+08:00")
        rows = [{**bar(d),"available_at":d+"T07:01:00Z"} for d in req.expected_sessions]
        Synthetic(self.reg,read=lambda r,c:[*rows,{**bar(req.end_date,11),"available_at":"2025-01-03T08:00:00Z"}])
        self.assertEqual(self.gateway.fetch(req).records,rows)
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(req,as_of="2025-01-03T06:59:00Z"))
