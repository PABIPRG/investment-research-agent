"""自定义 HTTP 数据源：所有传输和 DNS 均注入，零网络。"""
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
from huohuo.contracts import Invalid
from huohuo.data_plane import DataProviderRegistry, DataGateway, DataRequest, DailyBarCache, ProviderUnavailableError
from huohuo.data_plane.providers.http_custom import *
from huohuo.data_plane.providers.http_custom import _NoRedirect
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore
from huohuo.data_plane.http import handle

SECRET = "private-token-123"
PAYLOAD = {"data": {"items": [{"day": "20260102", "price": "12.3", "open": 12, "high": 13, "low": 11, "volume": "45"}]}}

def spec(auth="none"):
    return {"capabilities": ["daily_ohlcv"], "records_path": "data.items", "field_map": {"price": "close"}, "transport": {"auth_type": auth, "auth_name": "X-Key", "query_params": {"symbol": "{symbol}"}}}

def adapter(auth="none", transport=None, **kwargs):
    s = spec(auth)
    return HttpCustomProvider(build_http_custom_meta("my_http", "我的接口", "https://8.8.8.8/bars", s), s, transport=transport or (lambda *a, **k: (200, json.dumps(PAYLOAD).encode(), {})), **kwargs)

class HttpCustomTests(unittest.TestCase):
    def test_http_disables_environment_proxies(self):
        with patch.dict("os.environ", {"HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1"}), patch(
            "huohuo.data_plane.providers.http_custom.build_opener"
        ) as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.status, response.headers = 200, {}
            response.read.return_value = b"[]"
            HttpCustomProvider._http("https://8.8.8.8", method="GET", headers={}, body=None, timeout=1)
            handlers = opener.call_args.args
            self.assertIsInstance(handlers[0], ProxyHandler)
            self.assertEqual(handlers[0].proxies, {})
            self.assertIsInstance(handlers[1], _NoRedirect)

    def test_health_path_skips_business_params_and_rounds_latency(self):
        for method in ("GET", "POST"):
            for status in (200, 500):
                with self.subTest(method=method, status=status):
                    s = spec("query")
                    s["transport"].update(method=method, health_path="/health?ping=1")
                    calls = []
                    def transport(url, **kwargs):
                        calls.append((url, kwargs))
                        return status, b"{}", {}
                    times = iter([1, 1.01234567])
                    provider = HttpCustomProvider(build_http_custom_meta("probe", "探针", "https://8.8.8.8/bars", s), s,
                                                  transport=transport, clock=lambda: next(times))
                    result = provider.check_health({"api_key": SECRET})
                    self.assertEqual(result["status"], "healthy" if status == 200 else "unhealthy")
                    self.assertEqual(result["latency_ms"], 12.35)
                    self.assertEqual(dict(parse_qsl(urlsplit(calls[0][0]).query)), {"ping": "1", "X-Key": SECRET})
                    self.assertEqual(calls[0][1]["method"], "GET")
                    self.assertIsNone(calls[0][1]["body"])

    def test_url_guards(self):
        for url in ("http://8.8.8.8", "https://127.0.0.1", "https://10.0.0.1", "https://192.168.1.1", "https://169.254.169.254", "https://user:pass@8.8.8.8", "https://[::1]", "https://[::ffff:127.0.0.1]"):
            with self.subTest(url=url), self.assertRaises(Invalid): validate_custom_endpoint_url(url)
        self.assertEqual(validate_custom_endpoint_url("http://127.0.0.1", allow_local_network=True), "http://127.0.0.1")
        for url in ("http://169.254.169.254", "http://[fe80::1]", "http://224.0.0.1", "http://0.0.0.0"):
            with self.assertRaises(Invalid): validate_custom_endpoint_url(url, allow_local_network=True)
        with self.assertRaises(Invalid): validate_custom_endpoint_url("https://example.test", resolver=lambda *a, **k: [(2,1,6,"",("10.0.0.1",443))])
        with self.assertRaises(ProviderUnavailableError): adapter(transport=lambda *a, **k: (302,b"[]",{})).fetch(DataRequest("daily_ohlcv"), {})
        with self.assertRaises(Invalid): _NoRedirect().redirect_request(None,None,302,"",{},"https://8.8.4.4")

    def test_mapping_and_normalization(self):
        self.assertEqual(extract_records(PAYLOAD,"data.items")[0]["price"], "12.3")
        self.assertEqual(apply_field_map([{"a":1}], {"a":"close"}), [{"close":1}])
        for payload in ({}, [1]):
            with self.assertRaises(Invalid): extract_records(payload, "")
        response=adapter().fetch(DataRequest("daily_ohlcv", start_date="2026-01-01", end_date="2026-01-03"), {})
        self.assertEqual(response.records[0]["close"],12.3)
        self.assertEqual(response.records[0]["date"],"2026-01-02")
        self.assertFalse(response.volume_verified)
        self.assertEqual(response.volume_unit,"unknown")
        with self.assertRaises(ProviderUnavailableError): adapter().fetch(DataRequest("daily_ohlcv", requires_volume_verified=True),{})

    def test_auth_and_redaction(self):
        for auth in ("none","bearer","header","query"):
            calls=[]
            def transport(url, **kwargs):
                calls.append((url, kwargs))
                return 200,json.dumps(PAYLOAD).encode(),{}
            provider=adapter(auth, transport)
            provider.fetch(DataRequest("daily_ohlcv",symbol="600519"), {"api_key":SECRET})
            url, args=calls[0]
            self.assertIn("symbol=600519",url)
            if auth=="bearer": self.assertEqual(args["headers"]["Authorization"],"Bearer "+SECRET)
            elif auth=="header": self.assertEqual(args["headers"]["X-Key"],SECRET)
            elif auth=="query": self.assertIn("X-Key="+SECRET,url)
            else: self.assertNotIn(SECRET,str(calls))
            def failed(*a,**k): raise RuntimeError("拒绝 "+SECRET)
            provider._transport=failed
            with self.assertRaises(ProviderUnavailableError) as error: provider.fetch(DataRequest("daily_ohlcv"),{"api_key":SECRET})
            self.assertNotIn(SECRET,str(error.exception))
            self.assertNotIn(SECRET,json.dumps(provider.check_health({"api_key":SECRET})))

    def test_post_query_auth_and_short_encoded_secret(self):
        from urllib.parse import quote
        s = spec("query")
        s["transport"]["method"] = "POST"
        calls = []
        def transport(url, **kwargs):
            calls.append((url, kwargs))
            return 200, json.dumps(PAYLOAD).encode(), {}
        provider = HttpCustomProvider(build_http_custom_meta("post_http", "POST 接口", "https://8.8.8.8", s), s, transport=transport)
        provider.fetch(DataRequest("daily_ohlcv", symbol="600519"), {"api_key": SECRET})
        self.assertIn("X-Key=" + SECRET, calls[0][0])
        self.assertEqual(json.loads(calls[0][1]["body"]), {"symbol": "600519"})
        for key in ("xy", "tok/a+b?c"):
            def failed(*a, **k):
                raise RuntimeError(key + " " + quote(key, safe=""))
            provider._transport = failed
            result = provider.check_health({"api_key": key})
            self.assertNotIn(key, result["message"])
            self.assertNotIn(quote(key, safe=""), result["message"])

    def test_health_and_limits(self):
        self.assertEqual(adapter("bearer").check_health({})["status"],"unconfigured")
        times=iter([1,1.025])
        health=adapter(clock=lambda: next(times)).check_health({})
        self.assertEqual(health["status"],"healthy")
        self.assertAlmostEqual(health["latency_ms"],25)
        self.assertEqual(adapter(transport=lambda *a,**k:(200,b"bad",{})).check_health({})["status"],"unhealthy")
        with self.assertRaises(ProviderUnavailableError): adapter(transport=lambda *a,**k:(200,b" "*(MAX_RESPONSE_BYTES+1),{})).fetch(DataRequest("daily_ohlcv"),{})
        for change in ({"records_path":"a..b"},{"capabilities":[]},{"adjustments":[]},{"transport":{"health_path":"https://evil.test"}},{"transport":{"health_path":"//evil.test"}},{"transport":{"timeout_sec":31}},{"transport":{"query_params":{"x":"{unknown}"}}}):
            with self.assertRaises(Invalid): normalize_custom_http_spec({**spec(),**change})

    def test_registry_gateway_http_lifecycle(self):
        with tempfile.TemporaryDirectory() as directory, closing(
                SqliteBusinessStore(Path(directory)/"business.sqlite3")) as store:
            registry=DataProviderRegistry(store)
            cache=DailyBarCache(store)
            gateway=DataGateway(registry,bar_cache=cache,completed_cutoff=lambda:"2026-01-03")
            class Handler:
                command="POST"
                server=SimpleNamespace(config={"principal":"alice"},data_plane_registry=registry,data_plane_cache=cache,data_plane_gateway=gateway)
                def authorized(self,role): pass
                def body(self): return self.payload
                def reply(self,status,body): self.status,self.result=status,body
            h=Handler()
            h.payload=dict(provider_kind="http_custom",provider_id="my_http",display_name="我的接口",endpoint_url="https://8.8.8.8/bars",custom_spec=spec("bearer"))
            handle(h,["data-plane","custom-providers"])
            self.assertEqual(h.status,200)
            self.assertFalse(h.result["provider"]["enabled"])
            self.assertIsNone(registry.get_meta("my_http","bob"))
            self.assertIsNone(registry.get_provider("my_http"))
            self.assertNotIn("my_http",registry.preferences("bob"))
            with self.assertRaises(Invalid): registry.save_config("bob","my_http",{"api_key":SECRET})
            view=registry.save_config("alice","my_http",{"api_key":SECRET})
            self.assertNotIn(SECRET,json.dumps(view))
            registry.update_preferences("alice",[{"provider_id":"my_http","enabled":True,"priority":1}])
            with patch.object(HttpCustomProvider,"_http",staticmethod(lambda *a,**k:(200,json.dumps(PAYLOAD).encode(),{}))):
                response=gateway.fetch(DataRequest("daily_ohlcv",symbol="600519",principal="alice",start_date="2026-01-02",end_date="2026-01-02"))
                self.assertEqual(response.provider_id,"my_http")
                self.assertEqual(cache.stats()["total_bars"],0)
                self.assertFalse(gateway.fetch(DataRequest("daily_ohlcv",symbol="600519",principal="alice",start_date="2026-01-02",end_date="2026-01-02")).cache_hit)
                with self.assertRaises(ProviderUnavailableError):
                    gateway.fetch(DataRequest("daily_ohlcv",symbol="600519",principal="bob",start_date="2026-01-02",end_date="2026-01-02"))
                h.payload={"provider_id":"my_http"}
                with self.assertRaises(Invalid):
                    handle(h,["data-plane","test-connection"])
            self.assertNotIn(SECRET,json.dumps(registry.list_providers("alice")))
            h.payload={"symbol":"600519"}
            handle(h,["data-plane","cache","invalidate"])
            self.assertEqual(h.result["deleted"], 0)
            h.payload={"provider_id":"my_http"}
            handle(h,["data-plane","custom-providers","delete"])
            for table in ("data_source_providers","data_source_configs","data_source_health"):
                self.assertEqual(store._connect().execute(f"SELECT count(*) FROM {table} WHERE principal=? AND provider_id=?",("alice","my_http")).fetchone()[0],0)
            self.assertIsNone(registry.get_meta("my_http","alice"))
