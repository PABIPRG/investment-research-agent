"""仅监听 loopback 的实例 API；身份来自实例凭据，不接受请求自行声明。"""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qsl, unquote

from .contracts import Invalid, canonical, text
from .execution import Conflict, Missing, Repository
from .research_partner.ports import StorageFactory
from .research import snapshot
from .research_entities.bounded import collect
from .research_entities.resolution import resolve
from .research_entities.security_search import search as search_securities
from .mandates import Mandates
from .investment.service import Investment
from .investment.collections import CollectionProvider
from .research_entities.tool_bridge import ResearchToolBridge
from .strategies.service import Strategies
from .strategies.http import handle as strategy_http
from .runtime_services import install as install_runtime, handle as runtime_http
from .research_partner.market_sources import collect_market, MARKET_OPERATIONS
from pydantic import ValidationError
from .research_partner.errors import (
    Conflict as CoreConflict, InvalidRequest, NotFound, StorageCorruption, StorageUnavailable, Unauthorized,
)
from .deliverables.service import Deliverables


def fields(body, required):
    if not isinstance(body, dict) or set(body) != set(required):
        raise Invalid("unexpected or missing fields")
    return body


class Service(ThreadingHTTPServer):
    daemon_threads = True
    # Windows SO_REUSEADDR permits a second listener on the same port. An
    # instance API must fail closed instead of appearing to start twice.
    allow_reuse_address = os.name != "nt"

    def __init__(self, config, researcher=snapshot, *, storage_factory: StorageFactory | None = None):
        if config.get("host") != "127.0.0.1":
            raise Invalid("only loopback instances are supported")
        self.config = config
        # 先取得本实例端口；重复启动不得迁移数据库或中断现有任务。
        super().__init__((config["host"], config["port"]), Handler)
        try:
            # Load native numerical DLLs before Windows begins creating request
            # threads. A first import inside a backtest can block Thread.start.
            if os.name == "nt":
                from importlib.util import find_spec
                if find_spec("numpy") is not None:
                    __import__("numpy")
            self.repo = Repository(Path(config["database"]), storage_factory=storage_factory)
            self.mandates = Mandates(self.repo, config.get("instance_id", config["principal"]))
            self.repo.recover(abandoned=True)
            self.investment = Investment(self.mandates.store)
            self.strategies = Strategies(self.mandates.store)
            self.research_tools = ResearchToolBridge(self.repo, self.mandates.entities, strategies=self.strategies)
            # Real files live beside the business database, outside the model workspace.
            self.deliverables = Deliverables(Path(config['database']).parent, self.research_tools.delivery_evidence)
            self.researcher = researcher
            self.strategies.recovery()
            install_runtime(self)
            self.mandates.store.close_current_connection()
        except BaseException:
            super().server_close()
            if getattr(self, "repo", None) is not None:
                self.repo.close()
            raise

    def server_close(self):
        # 启动、请求和停止可能分属不同线程。尚在收尾的请求由 Handler.finish 释放连接。
        super().server_close()
        if getattr(self, "mandates", None) is not None:
            self.mandates.store.close_current_connection()


class Handler(BaseHTTPRequestHandler):
    server: Service
    server_version = "Huohuo/1.0.0"

    def log_message(self, *_):
        pass  # 不向日志写入 URL、凭据或研究内容。

    def setup(self):
        super().setup()
        self.connection.settimeout(15)

    def finish(self):
        try:
            super().finish()
        finally:
            # ThreadingHTTPServer 的请求线程结束后不会复用；不能一直保留其 SQLite 连接。
            self.server.mandates.store.close_current_connection()

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def do_OPTIONS(self):
        self.reply(403, {"error": "browser_origin_not_allowed"})

    def reply(self, status, body):
        encoded = canonical(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def authorized(self, role):
        expected = "Bearer " + self.server.config[role + "_token"]
        if not secrets.compare_digest(self.headers.get("Authorization", ""), expected):
            raise PermissionError("invalid credentials")

    def chat_session(self):
        header = self.headers.get("X-Huohuo-Chat-Session")
        return text(unquote(header),"chat session",200) if header is not None else None

    def mandate_reply(self, code, result):
        core, principal = self.server.mandates, self.server.config["principal"]
        chat = self.chat_session()
        if chat is not None:
            from .data_plane.mandate_reads import filter_results
            with core.store.transaction():
                for item in result.get("items",[result]):
                    filter_results(core.store,principal,item,chat=chat)
        return self.reply(code,result)

    def body(self, max_size=100_000):
        if self.headers.get("Transfer-Encoding"):
            raise Invalid("transfer encoding not supported")
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise Invalid("invalid content length") from None
        if size < 2 or size > max_size:
            raise Invalid("body size outside bounds")
        if self.headers.get_content_type() != "application/json":
            raise Invalid("expected application/json")
        try:
            return json.loads(self.rfile.read(size), parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        except (ValueError, UnicodeError):
            raise Invalid("invalid json") from None

    def handle_request(self):
        from .research_entities.security_search import identity_context
        from .research_entities.research_scope import research_scope, valid_scope
        market_scope = self.headers.get("X-Huohuo-Research-Scope", "primary")
        if not valid_scope(market_scope):
            market_scope = "restricted"
        # Free text cannot reliably distinguish six-digit values and personal
        # notes from tickers. Only an explicit, single-term form can request
        # keyword suggestions. Chat routes and missing/ambiguous headers never can.
        catalog_only = not (self.path == "/entities/search" and
                            self.headers.get_all("X-Huohuo-Directory-Mode") == ["suggest"])
        with identity_context(self.server.data_plane_gateway,self.server.config["principal"]), \
                research_scope(market_scope, catalog_only=catalog_only):
            self._dispatch()

    def _dispatch(self):
        try:
            host = f"127.0.0.1:{self.server.server_port}"
            if self.headers.get("Host") != host or self.headers.get("Origin"):
                raise PermissionError("untrusted request origin")
            parsed = urlsplit(self.path)
            if parsed.scheme or parsed.netloc or (parsed.query and not (parsed.path == "/executions" and self.command == "GET")):
                raise Invalid("invalid request path")
            parts = parsed.path.strip("/").split("/")
            config, repo = self.server.config, self.server.repo
            if runtime_http(self, parts): return
            if parts[0] == 'deliverables':
                self.authorized('user')
                if parts == ['deliverables', 'create'] and self.command == 'POST':
                    body = fields(self.body(max_size=1_010_000), ('session_id', 'call_id', 'spec'))
                    return self.reply(200, self.server.deliverables.create(config['principal'], body['session_id'], body['call_id'], body['spec']))
                if parts == ['deliverables', 'inspect'] and self.command == 'POST':
                    body = self.body()
                    if 'source_call_id' in body:
                        fields(body, ('session_id', 'source_call_id'))
                        return self.reply(200, self.server.deliverables.by_call(config['principal'], body['session_id'], body['source_call_id']))
                    fields(body, ('session_id', 'id'))
                    return self.reply(200, self.server.deliverables.inspect(config['principal'], body['session_id'], body['id']))
                if parts == ['deliverables', 'download'] and self.command == 'POST':
                    body = self.body()
                    fields(body, ('id', 'part', 'session_id') if 'session_id' in body else ('id', 'part'))
                    meta, raw = self.server.deliverables.download(config['principal'], body['id'], body['part'], body.get('session_id'))
                    from urllib.parse import quote
                    self.send_response(200)
                    self.send_header('Content-Type', meta['media_type'])
                    if meta['media_type'].startswith(('text/html', 'image/svg+xml')):
                        self.send_header('Content-Security-Policy', "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'")
                    self.send_header('Content-Length', str(len(raw)))
                    self.send_header('Content-Disposition', "attachment; filename*=UTF-8''" + quote(meta['filename'], safe=''))
                    self.send_header('Cache-Control', 'no-store')
                    self.send_header('X-Content-Type-Options', 'nosniff')
                    self.send_header('X-Content-SHA256', meta['sha256'])
                    self.end_headers()
                    try:
                        self.wfile.write(raw)
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    return
                raise Missing('endpoint not found')
            if parts[0] == "strategies":
                self.authorized("user")
                return strategy_http(self, parts)
            elif parts[0] == "investment":
                self.authorized("user")
                inv, principal = self.server.investment, config["principal"]
                if self.command == "GET" and parts == ["investment","account"]: return self.reply(200,inv.account(principal,self.server.market))
                if self.command == "GET" and parts == ["investment"]: return self.reply(200, inv.read(principal))
                if self.command == "GET" and len(parts)==3 and parts[1]=="previews": return self.reply(200,inv.inspect_preview(principal,parts[2]))
                if self.command == "POST":
                    body=self.body()
                    if parts == ["investment","account","chat"]:
                        from .contracts import text as require_text
                        if not isinstance(body, dict) or set(body) != {"session_id"}:
                            raise Invalid("账户查询需要当前对话")
                        require_text(body["session_id"],"会话",200)
                        return self.reply(200,inv.account(principal,self.server.market,chat=body["session_id"]))
                    if parts == ["investment","valuation","save"]:
                        return self.reply(200,inv.save_valuation(principal,self.server.market,body))
                    if parts == ["investment","bind-collection"]: return self.mandate_reply(200,self.server.mandates.investment_binding.bind(principal,body))
                    if parts == ["investment","preview"]: return self.reply(200,inv.preview(principal,body))
                    if parts == ["investment","risk-parse"]: return self.reply(200,inv.parse_risk(body))
                    if parts == ["investment","commit"]: return self.reply(200,inv.commit(principal,body))
                    if parts == ["investment","snapshot"]:
                        fields(body,("version",)); return self.reply(200,inv.snapshot(principal,body["version"]))
                    if parts == ["investment","collection"]:
                        fields(body,("collection","version")); return self.reply(200,CollectionProvider(inv,principal).read_snapshot(body["collection"],body["version"]))
            elif parts == ["research-tools", "run"] and self.command == "POST":
                self.authorized("user")
                body=fields(self.body(), ("session_id","call_id","tool_id","arguments"))
                return self.reply(200,self.server.research_tools.run(config["principal"],body["session_id"],body["call_id"],body["tool_id"],body["arguments"]))
            elif parts == ["research-tools", "evidence"] and self.command == "POST":
                self.authorized("user")
                body = self.body()
                fields(body, ("session_id", "evidence_id", "include_context") if isinstance(body, dict) and "include_context" in body else
                       ("session_id", "evidence_id"))
                include_context = body.get("include_context", False)
                if type(include_context) is not bool:
                    raise Invalid("include_context must be boolean")
                return self.reply(200, self.server.research_tools.evidence(
                    config["principal"], body["session_id"], body["evidence_id"], include_context=include_context))
            elif parts == ["entities", "search"] and self.command == "POST":
                self.authorized("user")
                body=fields(self.body(), ("query",))
                return self.reply(200, search_securities(body["query"],gateway=self.server.data_plane_gateway,principal=config["principal"]))
            elif parts == ["entities", "resolve"] and self.command == "POST":
                self.authorized("user")
                body=self.body()
                fields(body, ("query","session_id","mention_texts") if "mention_texts" in body else ("query","session_id"))
                return self.reply(200, self.server.mandates.entities.resolve(config["principal"],body["session_id"],body["query"],body.get("mention_texts")))
            elif parts == ["entities", "snapshot"] and self.command == "POST":
                self.authorized("user")
                body=fields(self.body(), ("session_id","snapshot_id","version"))
                return self.reply(200, self.server.mandates.entities.snapshot(config["principal"],body["session_id"],body["snapshot_id"],body["version"]))
            elif parts == ["entities", "confirm"] and self.command == "POST":
                self.authorized("user")
                body=self.body()
                keys=("session_id","snapshot_id","version","choices","source_call")
                fields(body, keys+("expected_versions",) if isinstance(body,dict) and "expected_versions" in body else keys)
                return self.reply(200, self.server.mandates.entities.confirm(config["principal"],body["session_id"],body["snapshot_id"],body["version"],body["choices"],body["source_call"],expected_versions=body.get("expected_versions")))
            elif parts[0] == "notifications":
                self.authorized("user")
                service=self.server.mandates.notifications
                if parts==['notifications','webpush'] and self.command=='GET':
                    return self.reply(200,service.webpush.view(config['principal']))
                if len(parts)==3 and parts[:2]==['notifications','webpush'] and self.command=='POST':
                    action=parts[2];body=self.body()
                    if action=='initialize':
                        fields(body,())
                        return self.reply(200,service.webpush.initialize())
                    if action=='subscribe':return self.reply(200,service.webpush.subscribe(config['principal'],body))
                    if action=='remove':
                        fields(body,('id','expected_revision'))
                        if type(body['expected_revision']) is not int:raise Invalid('设备版本无效')
                        return self.reply(200,service.webpush.remove(config['principal'],body['id'],body['expected_revision']))
                if parts==["notifications","config"]:
                    if self.command=="GET":return self.reply(200,service.config(config["principal"]))
                    if self.command=="POST":return self.reply(200,service.save(config["principal"],self.body()))
                if parts==["notifications","adaptive"]:
                    if self.command=="GET":return self.reply(200,service.adaptive_config(config["principal"]))
                    if self.command=="POST":return self.reply(200,service.save_adaptive(config["principal"],self.body()))
                if parts==["notifications","feedback"] and self.command=="POST":
                    return self.reply(200,service.feedback(config["principal"],self.body()))
                if parts==["notifications"] and self.command=="GET":return self.reply(200,service.list(config["principal"]))
                if parts==["notifications","in-app"] and self.command=="GET":return self.reply(200,service.in_app(config["principal"]))
                if parts==["notifications","in-app","respond"] and self.command=="POST":
                    body=fields(self.body(),('id',))
                    return self.reply(200,service.acknowledge_app(config['principal'],body['id']))
                if parts==["notifications","attention"] and self.command=="GET":return self.reply(200,service.attention.list(config['principal']))
                if parts==["notifications","attention","respond"] and self.command=="POST":
                    body=fields(self.body(),('id','action','request_key'))
                    if not isinstance(body['request_key'],str) or not 8<=len(body['request_key'])<=200:raise Invalid('提醒操作标识无效')
                    return self.reply(200,service.attention.respond(config['principal'],body['id'],body['action'],body['request_key']))
                # 仅 Host 持用户能力访问；不注册为浏览器可提交的 bridge 或模型工具。
                if parts==["notifications","attention","sessions"] and self.command=="POST":
                    body=fields(self.body(),('items','observed','origin'))
                    from .notifications.presentation import product_link
                    origin=body['origin'] if product_link({},body['origin']) else ''
                    with service.store.transaction():
                        service.store.repositories.notifications.set_origin(origin)
                        result=service.attention.sync_sessions(config['principal'],body['items'],body['observed'])
                    return self.reply(200,result)
                if parts==["notifications","tests"] and self.command=="GET":return self.reply(200,service.tests.list(config["principal"]))
                if len(parts)==3 and parts[:2]==["notifications","tests"] and self.command=="POST":
                    action=parts[2];body=self.body()
                    if action in {"prepare","send","inspect","cancel"}:
                        if not isinstance(body,dict) or 'session_id' not in body:raise Invalid('缺少会话绑定')
                        session=body.pop('session_id')
                        if action in {'inspect','cancel'}:
                            fields(body,('test_id',))
                            result=getattr(service.tests,action)(config['principal'],session,body['test_id'])
                        else:result=getattr(service.tests,action)(config['principal'],session,body)
                        return self.reply(200,result)
            elif parts[0] == "t-trade":
                self.authorized("user")
                service=self.server.mandates.t_trade
                if self.command=="POST" and parts==["t-trade","create"]:
                    return self.mandate_reply(201,service.create(config["principal"],self.body()))
                if self.command=="POST" and parts==["t-trade","cancel"]:
                    return self.reply(200,service.cancel(config["principal"],self.body(),chat=self.chat_session()))
                if self.command=="POST" and parts==["t-trade","disable"]:
                    return self.reply(200,service.disable(config["principal"],self.body()))
                raise Missing("endpoint not found")
            elif parts[0] == "mandates":
                self.authorized("user")
                core, principal = self.server.mandates, config["principal"]
                send_view = self.mandate_reply

                if self.command == "GET":
                    if parts == ["mandates"]: return send_view(200, core.list(principal))
                    if parts == ["mandates", "summaries"]:
                        return send_view(200, core.list(principal, summary=True))
                    if len(parts) == 4 and parts[:3] == ["mandates", "summaries", "after"]:
                        if not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", parts[3]):
                            raise Invalid("invalid mandate cursor")
                        return send_view(200, core.list(principal, summary=True, cursor=parts[3]))
                    if len(parts) == 3 and parts[2] == "summary":
                        return send_view(200, core.get(principal, parts[1], summary=True))
                    if 4 <= len(parts) <= 6 and parts[2] == "history":
                        from .mandate_history import history_page
                        return self.reply(200, history_page(core, principal, parts[1], *parts[3:],chat=self.chat_session()))
                    if len(parts) == 2: return send_view(200, core.get(principal, parts[1]))
                if self.command == "POST":
                    body=self.body()
                    if parts == ["mandates", "preflight"]: return self.reply(200, core.preflight_create(principal, body))
                    if parts == ["mandates"]: return send_view(201, core.create(principal, body))
                    if len(parts)==3: return send_view(200, core.command(principal,parts[1],parts[2],body))
            elif parts[0] == "executions" or parts == ["health"]:
                self.authorized("user")
                principal = config["principal"]
                chat = self.chat_session()
                if self.command == "GET":
                    if parts == ["executions"]:
                        try:
                            pairs = parse_qsl(parsed.query, keep_blank_values=True, strict_parsing=True, max_num_fields=3)
                        except ValueError:
                            raise Invalid('invalid research query') from None
                        if any(k not in ('status','before','category') for k,v in pairs) or len(dict(pairs)) != len(pairs):
                            raise Invalid('invalid research query')
                        return self.reply(200, repo.recent(principal, chat=chat, **dict(pairs)))
                    if parts == ["health"]:
                        return self.reply(200, {"status": "ok", "version": "1.0.0", "schema": 1})
                    if len(parts) == 2:
                        return self.reply(200, repo.get(principal, parts[1], chat=chat))
                    if len(parts) == 3 and parts[2] in ("events", "evidence"):
                        data = (repo.history(principal, parts[1]) if parts[2] == "events"
                                else repo.evidence(principal, parts[1], chat=chat))
                        return self.reply(200, data)
                if self.command == "POST":
                    body = self.body()
                    if parts == ["executions"]:
                        fields(body, ("request_key", "scope", "question"))
                        return self.reply(201, repo.request_research(principal, body["request_key"], body["scope"], body["question"], chat=chat))
                    if len(parts) == 3 and parts[2] in ("cancel", "retry"):
                        fields(body, ("request_key", "expected_revision"))
                        return self.reply(200, repo.command(principal, parts[1], parts[2], body["request_key"], body["expected_revision"]))
            elif parts[0] == "worker":
                self.authorized("worker")
                if self.command == "POST":
                    body = self.body()
                    if parts == ['worker','notifications','tick']:
                        fields(body,())
                        self.server.mandates.notifications.tick()
                        return self.reply(200,{'ok':True})
                    if parts == ["worker", "discover"]:
                        fields(body, ())
                        store = self.server.mandates.store
                        if getattr(store, "source_gateway", None):
                            result = self.server.mandates.sources.discover()
                            result.setdefault("calendar","not_requested")
                            return self.reply(200,result)
                        try:
                            self.server.calendar.refresh()
                            calendar_state = 'available'
                        except Exception:
                            calendar_state = 'unavailable'
                        return self.reply(200,dict(self.server.mandates.sources.discover(), calendar=calendar_state))
                    if parts == ["worker", "claim"]:
                        from .research_partner.model_admission import POLICY
                        fields(body, ("worker_id", "admission_policy", "lane") if 'lane' in body else ("worker_id", "admission_policy"))
                        if body['admission_policy'] != POLICY:
                            raise Invalid('worker 模型准入协议不兼容；请成组更新 worker 与侧车')
                        lane=body.get('lane','research')
                        if lane == 'strategy':
                            return self.reply(200,self.server.strategies.tasks.claim(config['principal'],body['worker_id']))
                        if lane != 'research': raise Invalid('未知执行资源类型')
                        self.server.mandates.tick()
                        job=repo.claim(body["worker_id"])
                        if job:
                            bound=self.server.mandates.store.repositories.jobs.mandate_id(job['execution_id'])
                            if bound and self.server.mandates.position_risk.bindings.for_mandate(bound[0]):job['position_rule']=True
                            elif bound:
                                from .research_partner.price_execution import binding
                                if binding(self.server.mandates,job['execution_id'],config['principal']):job['price_rule']=True
                            row=self.server.mandates.store.repositories.investment.execution_facts(job['execution_id'])
                            if row:job['investment_facts']={**self.server.investment.snapshot(row['principal'],row['version']),'collection':row['collection'],'mode':row['mode'],'members':json.loads(row['members'])}
                        return self.reply(200, job)
                    if parts == ["worker", "recover"]:
                        fields(body, ())
                        return self.reply(200, {"interrupted": repo.recover()})
                    if len(parts) == 4 and parts[1] == "attempts":
                        attempt, token = parts[2], self.headers.get("X-Attempt-Token", "")
                        if parts[3] == 'model-admission':
                            fields(body, ('phase',))
                            from .research_partner.model_admission import admit
                            return self.reply(200, admit(self.server, attempt, token, body['phase']))
                        if parts[3] == 'program-run':
                            fields(body, ())
                            from .research_partner.model_admission import run_program
                            return self.reply(200, run_program(self.server, attempt, token))
                        if parts[3]=='position-run':
                            fields(body,())
                            from .position_risk.execution import run
                            return self.reply(200,run(self.server,attempt,token))
                        if parts[3]=='price-run':
                            fields(body,())
                            from .research_partner.price_execution import run
                            return self.reply(200,run(self.server,attempt,token))
                        if parts[3] in ('strategy-run','strategy-result'):
                            with repo.session() as db:
                                _,stored=repo._attempt(db,attempt,token)
                                if stored['principal']!=config['principal']: raise PermissionError('wrong owner')
                                row=repo._view(stored)
                            if row['scope'].get('kind')!='strategy': raise Invalid('不是策略执行')
                            jid=row['scope']['job_id']; strategies=self.server.strategies
                            if parts[3]=='strategy-run':
                                fields(body,())
                                from .strategies.background import run
                                return self.reply(200,run(strategies,config['principal'],jid,token))
                            return self.reply(200,strategies.planner_finish(config['principal'],jid,token,body))
                        if parts[3] == "heartbeat":
                            fields(body, ())
                            row=repo.active(attempt,token)
                            if row['scope'].get('kind')=='strategy':
                                return self.reply(200,self.server.strategies.tasks.heartbeat(config['principal'],row['scope']['job_id'],token))
                            return self.reply(200, repo.heartbeat(attempt, token))
                        if parts[3] == "runtime":
                            return self.reply(200, repo.runtime_receipt(attempt, token, body))
                        if parts[3] == "finish":
                            return self.reply(200, repo.finish(attempt, token, body))
            elif len(parts) == 3 and parts[0] == "attempts" and parts[2] == "research" and self.command == "POST":
                # 此能力仅可读取本次执行绑定的对象；不持有 user/worker 凭据。
                auth = self.headers.get("Authorization", "")
                token = auth[7:] if auth.startswith("Bearer ") else ""
                job = repo.active(parts[1], token)
                fields(self.body(), ())
                if getattr(self.server.mandates.store, "source_gateway", None):
                    from .data_plane.tasks import collect_attempt
                    result = collect_attempt(self.server,job,parts[1],token)
                    return self.reply(200, {"execution_id": job["execution_id"], **result})
                document = self.server.mandates.bound_source(job["execution_id"])
                if document is None:
                    scope = job["scope"]
                    from .research_partner import intraday
                    if (scope["operation"] in intraday.INTERVALS and intraday.closed_for_execution(
                            self.server.mandates, self.server.mandates.store.repositories, job['execution_id'], repo.clock())):
                        # 已向模型提交的任务不重放，也不允许在休市后新发起报价请求。
                        document = {'scope': scope, 'status': 'unavailable', 'reason': 'intraday_waiting_open'}
                    elif scope["operation"] in MARKET_OPERATIONS:
                        document = collect_market(scope, self.server.market, self.server.calendar, execution_at=job["created_at"])
                    elif scope["operation"] == "quote_snapshot":
                        document = self.server.researcher(scope)
                    else:
                        document = collect(scope)
                # 采集在事务外执行；取消或租约过期后再次检查，禁止迟到写入。
                result = repo.save_evidence(parts[1], token, document)
                return self.reply(200, {"execution_id": job["execution_id"], **result})
            raise Missing("endpoint not found")
        except (PermissionError, Unauthorized):
            self.reply(403, {"error": "forbidden"})
        except (Invalid, InvalidRequest, ValidationError) as exc:
            self.reply(400, {"error": "invalid_request", "detail": str(exc)})
        except (Conflict, CoreConflict) as exc:
            self.reply(409, {"error": "conflict", "detail": str(exc)})
        except (Missing, NotFound):
            self.reply(404, {"error": "not_found"})
        except StorageUnavailable:
            self.reply(503, {"error": "storage_unavailable"})
        except StorageCorruption:
            self.reply(500, {"error": "storage_corruption"})
        except Exception:
            self.reply(500, {"error": "internal_error"})


def _parent_pipe_closed(kernel32, wintypes, handle):
    """Windows：非阻塞判断父进程管道的写端是否全部关闭。

    不能在后台线程里阻塞读 stdin：在 Windows 上它与请求线程中的大型 C 扩展
    导入（numpy/pandas 等）会互相卡死，实例随即停止接受连接，所有研究工具
    调用都变成“结果未确认”。stdin 不是管道（控制台/文件）时返回 False，
    让进程依赖 SIGTERM 正常退出，而不是自行关停。
    """
    import ctypes

    if kernel32.GetFileType(handle) != 3:  # FILE_TYPE_PIPE
        return False
    available = wintypes.DWORD()
    if kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None):
        return False
    return ctypes.get_last_error() == 109  # ERROR_BROKEN_PIPE


def parent_lifetime(shutdown):
    if sys.platform != 'win32':
        try:
            while os.read(sys.stdin.fileno(), 4096):
                pass
        except OSError:
            pass
        shutdown()
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    try:
        handle = wintypes.HANDLE(msvcrt.get_osfhandle(sys.stdin.fileno()))
    except (OSError, ValueError):
        return
    while not _parent_pipe_closed(kernel32, wintypes, handle):
        time.sleep(1)
    shutdown()


def guard_parent_lifetime():
    """Watch before initialization/migration; EOF must also end a half-started service."""
    on_exit = [lambda: os._exit(0)]
    threading.Thread(target=parent_lifetime, args=(lambda: on_exit[0](),), daemon=True).start()
    return lambda shutdown: on_exit.__setitem__(0, shutdown)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--parent-pipe", action="store_true")
    args = parser.parse_args()
    bind_shutdown = guard_parent_lifetime() if args.parent_pipe else None
    config = json.loads(Path(args.config).read_text(encoding='utf-8'))
    with Service(config) as service:
        if bind_shutdown:
            bind_shutdown(service.shutdown)
        print(canonical({"event": "listening", "port": service.server_port}), flush=True)
        from .research_entities.board_directory import maintain
        stop = threading.Event()
        refresh = threading.Thread(target=maintain, daemon=True,
                                   args=(service.data_plane_gateway, config["principal"], stop))
        refresh.start()
        try:
            service.serve_forever(poll_interval=0.2)
        finally:
            stop.set()
            refresh.join(timeout=1)


if __name__ == "__main__":
    main()
