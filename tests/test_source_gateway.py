"""Full-window failover, cancellation, provenance and bounded dispatch."""
import concurrent.futures
from dataclasses import replace
from datetime import date, timedelta
from threading import Event
from unittest.mock import Mock

from huohuo.data_plane import (AkShareProvider, DataGateway, DataRequest, DataResponse,
                               ProviderUnavailableError, TokenBucketLimiter, TushareProProvider)
from test_source_connections import SourceCase


def bar(day, price=2):
    return dict(date=day, open=price, high=price, low=price, close=price, volume=0, amount=0)


def daily(count=3, **kwargs):
    sessions = tuple((date(2025, 1, 1) + timedelta(days=i)).isoformat() for i in range(count))
    return DataRequest("daily_ohlcv", "600519", start_date=sessions[0], end_date=sessions[-1],
                       expected_sessions=sessions, strict_window=True, **kwargs)


class Synthetic:
    def __init__(self, reg, adapter="baostock", read=None):
        self.meta = reg.get_meta(adapter)
        self.calls = []
        self.read = read or (lambda req, _: [bar(d) for d in req.expected_sessions])
        reg.register(self)

    def fetch(self, request, config):
        self.calls.append((request, config))
        return DataResponse(self.meta.provider_id, self.meta.tier, request.capability, self.read(request, config),
                            symbol=request.symbol, adjustment=request.adjustment,
                            source_endpoint=self.meta.provider_id + ":daily",
                            observed_at="2025-12-01T00:00:00+00:00")


class SourceGatewayTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.a = Synthetic(self.reg)
        self.b = Synthetic(self.reg, "sina_tencent")
        self.cache = Mock()
        self.tick = 0
        self.make_gateway()

    def make_gateway(self, sleep=None):
        def advance(amount):
            self.tick += amount
        clock = lambda: self.tick
        self.limiter = TokenBucketLimiter(clock=clock, sleep=sleep or advance)
        self.gateway = DataGateway(self.reg, clock=clock, limiter=self.limiter, bar_cache=self.cache,
                                   completed_cutoff=lambda: "2025-12-31")

    def test_entire_window_switch_exact_coverage_and_no_old_cache(self):
        c = Synthetic(self.reg, "akshare")
        self.a.read = lambda req, _: [bar(d) for i,d in enumerate(req.expected_sessions) if i != 83]
        req = daily(250)
        result = self.gateway.fetch(req)
        self.assertEqual(result.provider_id, "sina_tencent")
        self.assertEqual(result.provenance["connection_id"], "sina_tencent")
        self.assertEqual(result.provenance["upstream"], "sina")
        self.assertEqual(result.coverage["accepted"], 250)
        self.assertEqual(self.b.calls[0][0].start_date, req.start_date)
        self.assertEqual([r["date"] for r in result.records], list(req.expected_sessions))
        self.assertFalse(c.calls or self.cache.method_calls)
        self.assertEqual([tuple(r) for r in self.db.execute(
            "select connection_id,status from data_source_attempts order by id")],
            [("baostock","failed"), ("sina_tencent","adopted")])
        self.b.read = self.a.read
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(req, connection_ids=("baostock","sina_tencent")))
        self.assertFalse(c.calls or self.cache.method_calls)

    def test_incomplete_unknown_calendar_bad_field_duplicate_and_future_windows(self):
        for read in (lambda d: [], lambda d: [bar(d[0])], lambda d: [bar(d[0])] * 3,
                     lambda d: [bar(s, float("nan")) for s in d], lambda d: [bar(s, -1) for s in d]):
            self.a.read = lambda req, _: read(req.expected_sessions)
            with self.assertRaises(ProviderUnavailableError):
                self.gateway.fetch(daily(connection_ids=("baostock",)))
        count = len(self.a.calls)
        for sessions in (None, (), ("2026-10-11",)):
            with self.assertRaises(ProviderUnavailableError):
                self.gateway.fetch(replace(daily(), expected_sessions=sessions))
        self.assertEqual(len(self.a.calls), count)
        self.assertFalse(self.cache.method_calls)

    def test_partial_bar_counts_are_only_diagnostics_and_a_retry_rechecks_every_day(self):
        req = daily(50,connection_ids=("baostock",))
        def damaged(q,c):
            return [bar(d) if i!=33 else {**bar(d),"high":1} for i,d in enumerate(q.expected_sessions)]
        self.a.read = damaged
        with self.gateway.execution() as run:
            gap, = run.fetch_many([req])
            self.assertEqual(gap["status"],"gap")
            self.assertEqual(gap["quality"],{"expected":50,"accepted":49,"rejected":1,"reason":"日线价格待核实"})
            self.assertFalse(run.sources)
            self.assertFalse(self.db.execute("SELECT 1 FROM data_source_adoptions").fetchone())
            self.a.read = lambda q,c:[bar(d,5) for d in q.expected_sessions]
            result = run.fetch(req)
            self.assertEqual(len(run.sources),1)
            self.assertEqual([row["close"] for row in result.records],[5]*50)
            self.assertEqual(len(self.a.calls),2)
        self.assertEqual([q.expected_sessions for q,_ in self.a.calls],[req.expected_sessions]*2)
        view = self.catalog.view("local")
        account = next(c for c in view["connections"] if c["connection_id"]=="baostock")
        self.assertEqual(account["history"][1]["quality"],gap["quality"])
        self.assertNotIn("quality",result.provenance)

    def test_cancelled_partial_window_never_uses_another_attempts_rows(self):
        req = daily(50,connection_ids=("baostock",))
        self.a.read = lambda q,c:[bar(d) for d in q.expected_sessions[:-1]]
        with self.gateway.execution() as run:
            gap, = run.fetch_many([req])
            self.assertEqual(gap["quality"]["accepted"],49)
            run.cancel()
            with self.assertRaises(ProviderUnavailableError):
                run.fetch(req)
        self.a.read = lambda q,c:[bar(q.expected_sessions[-1])]
        with self.gateway.execution() as other:
            missing, = other.fetch_many([req])
            self.assertEqual(missing["quality"]["accepted"],1)
            self.assertFalse(other.sources)
        self.assertEqual(len(self.a.calls),2)
        self.assertFalse(self.db.execute("SELECT 1 FROM data_source_adoptions").fetchone())

    def test_shared_execution_concurrent_but_no_reuse_on_another_run_or_revocation(self):
        started, release = Event(), Event()
        def read(req, _):
            started.set()
            release.wait(3)
            return [bar(d) for d in req.expected_sessions]
        self.a.read = read
        req = daily(7, connection_ids=("baostock",))
        with self.gateway.execution() as run, concurrent.futures.ThreadPoolExecutor(2) as pool:
            f = pool.submit(run.fetch, req)
            self.assertTrue(started.wait(3))
            g = pool.submit(run.fetch, req)
            release.set()
            f.result().records.clear()
            self.assertEqual(len(g.result().records), 7)
            self.assertEqual(len(run.fetch(req).records), 7)
            self.assertEqual(len(self.a.calls), 1)
            self.change("baostock", "pause", enabled=False)
            with self.assertRaises(ProviderUnavailableError):
                run.fetch(req)
        self.change("baostock", "resume", enabled=True)
        self.gateway.fetch(req)
        self.assertEqual(len(self.a.calls), 2)
        self.assertFalse(self.cache.method_calls)
        with self.assertRaises(ProviderUnavailableError):
            run.fetch(req)

    def test_revocation_during_fetch_prevents_writes_and_fallback(self):
        def disable(req, _):
            self.change("baostock", "pause", enabled=False)
            return [bar(d) for d in req.expected_sessions]
        self.a.read = disable
        with self.assertRaises(ProviderUnavailableError) as error:
            self.gateway.fetch(daily())
        self.assertEqual(error.exception.code, "SOURCE_CHANGED")
        self.assertFalse(self.b.calls)
        self.assertFalse(self.db.execute("select * from data_source_attempts where status='adopted'").fetchall())
        self.assertFalse(self.db.execute("select * from data_source_health where status='healthy'").fetchall())

    def test_context_cancellation_deadline_and_version_while_queued(self):
        with self.gateway.execution(budget=1) as run:
            run.fetch(daily())
            self.tick = 1
            with self.assertRaises(ProviderUnavailableError):
                run.fetch(daily())
        with self.gateway.execution() as run:
            run.cancel()
            with self.assertRaises(ProviderUnavailableError):
                run.fetch(daily())
        def pause(seconds):
            self.tick += seconds
            self.change("baostock", "pause-queued", enabled=False)
        self.make_gateway(pause)
        self.limiter.configure("baostock", 1, 1)
        self.limiter.try_acquire("baostock")
        with self.gateway.execution() as run, self.assertRaises(ProviderUnavailableError):
            run.fetch(daily())
        self.assertEqual(len(self.a.calls), 1)
        self.assertFalse(self.b.calls)

    def test_rate_queue_twenty_items_and_explicit_pending(self):
        self.limiter.configure("baostock", 2, 4)
        requests = [replace(daily(connection_ids=("baostock",)), symbol=str(600000+i)) for i in range(20)]
        with self.gateway.execution(budget=10) as run:
            results = run.fetch_many(requests)
        self.assertEqual(len(results), 20)
        self.assertEqual(self.tick, 8)
        self.assertTrue(all(r["status"] == "ok" for r in results))
        self.assertEqual(len(self.a.calls), 20)
        with self.gateway.execution(budget=1.1) as run:
            results = run.fetch_many(requests)
        self.assertEqual([r["status"] for r in results], ["ok"]*2 + ["pending"]*18)
        self.assertEqual(len(self.a.calls), 22)
        self.assertFalse(self.b.calls)

    def test_only_pending_item_retries_in_same_run(self):
        self.limiter.configure("baostock", 1, 20)
        requests = [replace(daily(connection_ids=("baostock",)), symbol=str(600000+i)) for i in range(21)]
        with self.gateway.execution(budget=10, queue=False) as run:
            self.assertEqual([r["status"] for r in run.fetch_many(requests)], ["ok"] * 20 + ["pending"])
            self.assertEqual(len(self.a.calls), 20)
            self.tick += 1
            self.assertTrue(all(r["status"] == "ok" for r in run.fetch_many(requests)))
            self.assertEqual([c[0].symbol for c in self.a.calls], [r.symbol for r in requests])
        self.tick += 1
        self.gateway.fetch(requests[0])
        self.assertEqual(len(self.a.calls), 22)

    def test_restricted_fields_only_leave_the_gateway_as_allowed(self):
        self.change("baostock", "restrict-fields", scope={"fields":["date", "close"]})
        self.a.read = lambda req, _: [dict(bar(d), note="PRIVATE") for d in req.expected_sessions]
        req = daily(connection_ids=("baostock",), required_fields=("date", "close"))
        reply = self.gateway.fetch(req)
        self.assertEqual([set(r) for r in reply.records], [{"date","close"}]*3)
        self.assertEqual(reply.raw_meta, {})
        for fields in [(), ("volume",)]:
            with self.assertRaises(ProviderUnavailableError):
                self.gateway.fetch(replace(req, required_fields=fields))
        self.assertEqual(len(self.a.calls), 1)

    def test_wrong_security_in_one_bar_invalidates_whole_series(self):
        self.a.read = lambda req, _: [dict(bar(d), symbol="000001") for d in req.expected_sessions]
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(daily(connection_ids=("baostock",)))
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_adoptions").fetchone()[0], 0)

    def test_isolation_explicit_failures_and_renewal(self):
        t = Synthetic(self.reg, "tushare_pro")
        profile = "enterprise:x"
        def add(name, target, rights):
            return self.create(name, target, config={"token": name}, scope={"rights": rights})
        rights = {"query":"allow","local":"allow"}
        add("another", "enterprise:y", rights)
        add("denied", profile, {"query":"allow"})
        main = add("main", profile, rights)
        backup = add("backup", profile, rights)
        def read(req, conf):
            if conf["token"] == "main":
                raise RuntimeError("synthetic-secret")
            return [bar(d) for d in req.expected_sessions]
        t.read = read
        req = daily(250, profile=profile, connection_ids=(main,backup))
        result = self.gateway.fetch(req)
        self.assertEqual(result.provenance["connection_id"], backup)
        self.assertEqual([c["token"] for _, c in t.calls], ["main","backup"])
        self.assertNotIn("synthetic-secret", str(self.catalog.view("local", profile)))
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(req, fallback_on=()))
        self.change(backup, "renew", profile, scope={"rights":rights, "max_days":30})
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(req, connection_ids=(backup,)))
        self.gateway.fetch(daily(30, profile=profile, connection_ids=(backup,)))
        self.assertEqual([c["token"] for _, c in t.calls], ["main","backup","main","backup"])
        self.assertFalse(self.a.calls or self.b.calls)

    def test_adapter_may_only_follow_agreed_upstreams(self):
        attempted = []
        def call(body):
            attempted.append(body["function"])
            if attempted[-1] == "stock_zh_a_daily":
                raise RuntimeError("failed")
            return {"ok": True, "records": [bar(d) for d in daily().expected_sessions]}
        self.reg.register(AkShareProvider(caller=call))
        req = daily(connection_ids=("akshare",), allowed_upstreams=("sina",))
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(req)
        self.assertEqual(attempted, ["stock_zh_a_daily"])
        result = self.gateway.fetch(replace(req, allowed_upstreams=("sina","eastmoney")))
        self.assertEqual(attempted, ["stock_zh_a_daily","stock_zh_a_daily","stock_zh_a_hist"])
        self.assertEqual(result.provenance["upstream"], "eastmoney")
        self.assertIn("stock_zh_a_hist", result.source_endpoint)
        self.command("upstream", "denied-sina", upstream="sina", expected_revision=0, enabled=False)
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(replace(req, connection_ids=("sina_tencent", "akshare")))
        self.assertFalse(self.b.calls)
        self.assertEqual(len(attempted), 3)

    def test_distinct_empty_and_policy_unknown(self):
        self.a.read = lambda *_: []
        with self.assertRaises(ProviderUnavailableError) as empty:
            self.gateway.fetch(daily(connection_ids=("baostock",)))
        self.assertEqual(empty.exception.code, "NO_RECORDS")
        with self.assertRaises(ProviderUnavailableError) as pending:
            self.gateway.fetch(daily(actions=("query","model")))
        self.assertEqual(pending.exception.code, "SCOPE_UNKNOWN")
        self.assertEqual(len(self.a.calls), 1)
