from __future__ import annotations

import hashlib
import json
import secrets
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from .contracts import Invalid, canonical, scope as validate_scope, text
from .research_entities.bounded import validate_financial_document
from .research_partner.adapters import open_ledger
from .research_partner.ports import BusinessStore, StorageFactory


class Conflict(RuntimeError):
    pass


class Missing(LookupError):
    pass


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def admitted_research(db, principal, evidence_id):
    """Only the current successful attempt and evidence named by its final result."""
    return db.executions.admitted_research(evidence_id, principal)


class Repository:
    """一个实例的执行台账，独立使用和完整产品共用同一存储契约。"""

    def __init__(self, path: Path, clock=time.time, *, storage_factory: StorageFactory | None = None):
        self.path = Path(path)
        self.clock = clock
        factory = open_ledger if storage_factory is None else storage_factory
        self._storage = factory(self.path)
        self.core_store: BusinessStore | None = None

    def activate(self) -> BusinessStore:
        self.core_store = self._storage.activate()
        return self.core_store

    def close(self) -> None:
        (self.core_store or self._storage).close()

    @contextmanager
    def session(self, write=False):
        store = self.core_store or self._storage
        standalone = self.core_store is None and not store.in_transaction
        try:
            with store.transaction() if write else store.read_snapshot():
                yield store.repositories
        finally:
            if standalone:
                store.close_current_connection()

    def _event(self, db, execution_id, kind, data=None):
        db.executions.append_event(execution_id, kind, canonical(data or {}), self.clock())

    def _view(self, row, *, chat=None, local=False):
        from .data_plane.history import permitted
        from .data_plane.mandate_reads import LOCAL, SESSION_ACTIONS
        result = permitted(self,row["principal"],"execution",row["id"],row["current_attempt"],row["result"],
                           LOCAL if local and chat is None else SESSION_ACTIONS,chat=chat)
        question = row["question"]
        store = getattr(self,"core_store",None)
        if getattr(store,"source_gateway",None) and store.repositories.watches.for_execution(row["id"], row["principal"]):
            # Older generated questions contained the low quote and target.
            question = "低吸后做T观察，按约定核对报价。"
        return {"execution_id": row["id"], "scope": json.loads(row["scope"]),
                "question": question, "status": row["status"], "revision": row["revision"],
                "current_attempt": row["current_attempt"], "created_at": row["created_at"],
                "updated_at": row["updated_at"], "result": result,
                **({"source_status": "unavailable"} if row["result"] and result is None else {})}

    @staticmethod
    def _owned(db, principal, execution_id):
        row = db.executions.owned(execution_id, principal)
        if row is None:
            raise Missing("execution not found")
        return row

    def create(self, principal, key, scope, question):
        text(principal, "principal", 200)
        text(key, "request key", 200)
        scope = validate_scope(scope)
        return self._create(principal, key, scope, question)

    def create_strategy(self, principal, key, scope, question):
        from .research_partner.strategy_tasks import validate_execution_scope
        return self._create(principal, key, validate_execution_scope(scope), question)

    def request_research(self, principal, key, scope, question, *, chat=None):
        """仅供经 user 认证的当场研究入口；委托任务不能借此补造人工授权。"""
        from .index_quotes import is_index
        if is_index(scope):
            raise Invalid('指数点位提醒须先确认指数和委托条件')
        with self.session(True) as db:
            result = self.create(principal, key, scope, question)
            if db.jobs.has_execution(result['execution_id']):
                raise Conflict('委托任务不能转成人工研究请求')
            if not db.executions.requested(result['execution_id']):
                self._event(db, result['execution_id'], 'research.requested', {'principal': principal})
            if chat and result.get("result"):
                return self.get(principal, result["execution_id"], chat=chat)
            return result

    def _create(self, principal, key, scope, question):
        text(principal, "principal", 200)
        text(key, "request key", 200)
        text(question, "question")
        fingerprint = digest({"scope": scope, "question": question})
        with self.session(True) as db:
            old = db.executions.by_key(principal, key)
            if old:
                if old["fingerprint"] != fingerprint:
                    raise Conflict("idempotency key reused with different content")
                return self._view(old)
            execution_id = str(uuid.uuid4())
            now = self.clock()
            db.executions.create(
                identifier=execution_id,
                principal=principal,
                request_key=key,
                fingerprint=fingerprint,
                scope=canonical(scope),
                question=question,
                status="queued",
                created_at=now,
                updated_at=now,
            )
            self._event(db, execution_id, "execution.created")
            return self._view(self._owned(db, principal, execution_id))

    def recent(self, principal, status=None, before=None, *, category=None, chat=None):
        if category not in (None, 'once'):
            raise Invalid('invalid research category')
        if status is not None and status not in ('queued','running','succeeded','failed','interrupted','cancelled'):
            raise Invalid('invalid research status')
        if before is not None:
            try:
                if not isinstance(before,str) or str(uuid.UUID(before)) != before.lower():
                    raise ValueError()
                before = before.lower()
            except (ValueError, AttributeError):
                raise Invalid('invalid research cursor') from None
        with self.session(write=chat is not None) as db:
            anchor = None
            if before is not None:
                anchor = db.executions.page_anchor(principal, before, once=category == "once")
                if anchor is None:
                    raise Invalid('invalid research cursor')
            rows = db.executions.recent(principal, status, anchor, 51, once=category == "once")
            return {'executions':[self._view(row,chat=chat) for row in rows[:50]],'limit':50,'has_more':len(rows)>50,
                    'next_cursor':rows[49]['id'] if len(rows)>50 else None}

    def get(self, principal, execution_id, *, chat=None):
        with self.session(write=chat is not None) as db:
            return self._view(self._owned(db, principal, execution_id),chat=chat)

    def history(self, principal, execution_id):
        with self.session() as db:
            self._owned(db, principal, execution_id)
            return [{"seq": r["seq"], "kind": r["kind"], "data": json.loads(r["data"]), "created_at": r["created_at"]}
                    for r in db.executions.events(execution_id)]

    def command(self, principal, execution_id, action, key, expected_revision):
        text(key, "command key", 200)
        if action not in ("cancel", "retry") or type(expected_revision) is not int:
            raise Invalid("invalid command")
        fingerprint = digest([execution_id, action, expected_revision])
        with self.session(True) as db:
            old = db.executions.command(principal, key)
            if old:
                if old["fingerprint"] != fingerprint:
                    raise Conflict("command key reused")
                return json.loads(old["receipt"])
            row = self._owned(db, principal, execution_id)
            if self.core_store is not None and db.jobs.has_execution(execution_id):
                raise Conflict("委托研究须通过委托管理，不接受单次任务旁路命令")
            allowed = ("queued", "running") if action == "cancel" else ("failed", "interrupted")
            if row["revision"] != expected_revision or row["status"] not in allowed:
                raise Conflict("version or state conflict")
            status = "cancelled" if action == "cancel" else "queued"
            if row["current_attempt"]:
                db.executions.end_attempt(status, row["current_attempt"])
            db.executions.change_status(status, self.clock(), execution_id)
            self._event(db, execution_id, "execution." + action)
            receipt = self._view(self._owned(db, principal, execution_id))
            db.executions.save_command(principal, key, fingerprint, canonical(receipt))
            return receipt

    def claim(self, worker, lease_seconds=30, *, lane="research", principal=None, execution_id=None):
        self._lease_duration(lease_seconds)
        with self.session(True) as db:
            if lane not in ('research', 'strategy', 'strategy_compute', 'strategy_candidate'):
                raise Invalid('invalid execution lane')
            core = getattr(self.core_store, "mandates", None)
            managed = getattr(self.core_store, "source_gateway", None)
            intervals = open_at = None
            if lane == 'research' and core is not None and not managed:
                from .research_partner.intraday import INTERVALS
                intervals = INTERVALS
                now = self.clock()
                if core.sources.quote_window(now) == 'open':
                    open_at = now
            from .data_plane.bound_jobs import available
            with db.executions.queued(lane, principal, execution_id, intervals=intervals, open_at=open_at) as candidates:
                row = next((e for e in candidates if not managed or not db.jobs.has_execution(e["id"])
                            or available(self.core_store, e["id"], claiming=True)), None)
            if row is None:
                return None
            if lane == 'research' and core is not None and not managed:
                from .research_partner.initial_quote import bind_on_claim
                bind_on_claim(db, row, self.clock())
            attempt_id, token = str(uuid.uuid4()), secrets.token_urlsafe(32)
            fence = row["fence"] + 1
            db.executions.start_attempt(
                identifier=attempt_id,
                execution_id=row["id"],
                worker=worker,
                fence=fence,
                token_hash=digest(token),
                lease_until=self.clock() + lease_seconds,
                started_at=self.clock(),
            )
            db.executions.run(fence, attempt_id, self.clock(), row["id"])
            self._event(db, row["id"], "attempt.claimed", {"attempt_id": attempt_id, "fence": fence})
            view = self._view(self._owned(db,row["principal"],row["id"]))
            if managed:
                from .data_plane.comparisons import worker_question
                view["question"] = worker_question(self.core_store,row["id"],view["question"])
            return {**view, "attempt_id": attempt_id,
                    "lease_token": token, "fence": fence, "lease_until": self.clock() + lease_seconds}

    @staticmethod
    def _lease_duration(seconds):
        if type(seconds) is not int or not 5 <= seconds <= 120:
            raise Invalid("lease duration outside bounds")

    def _attempt(self, db, attempt_id, token):
        a = db.executions.attempt(attempt_id)
        if a is None or not isinstance(token, str) or not secrets.compare_digest(a["token_hash"], digest(token)):
            raise Conflict("invalid execution capability")
        row = db.executions.find(a["execution_id"])
        return a, row

    def _active(self, db, attempt_id, token):
        a, row = self._attempt(db, attempt_id, token)
        if (a["status"] != "running" or row["status"] != "running" or a["lease_until"] <= self.clock()
                or row["current_attempt"] != a["id"] or row["fence"] != a["fence"]):
            raise Conflict("execution capability expired or revoked")
        if getattr(self, 'core_store', None) is not None:
            bound = db.jobs.guard(row['id'])
            if bound and (bound['status'] != 'tracking' or bound['revision'] != bound['current_revision'] or bound['generation'] != bound['current_generation']):
                raise Conflict('mandate execution capability revoked')
        return a, row

    def active(self, attempt_id, token):
        with self.session() as db:
            _, row = self._active(db, attempt_id, token)
            return self._view(row)

    def heartbeat(self, attempt_id, token, seconds=30):
        self._lease_duration(seconds)
        with self.session(True) as db:
            self._active(db, attempt_id, token)
            until = self.clock() + seconds
            db.executions.renew(until, attempt_id)
            return {"lease_until": until}

    def runtime_receipt(self, attempt_id, token, receipt):
        if not isinstance(receipt, dict) or set(receipt) != {"session_id", "message_id"}:
            raise Invalid("invalid runtime receipt")
        for value in receipt.values():
            text(value, "runtime reference", 200)
        with self.session(True) as db:
            a, row = self._active(db, attempt_id, token)
            encoded = canonical(receipt)
            if a["runtime_receipt"] and a["runtime_receipt"] != encoded:
                raise Conflict("runtime receipt already assigned")
            if not a["runtime_receipt"]:
                db.executions.record_runtime(encoded, attempt_id)
                self._event(db, row["id"], "runtime.accepted", receipt)
            return receipt

    def save_evidence(self, attempt_id, token, document, *, source_run=None):
        if not isinstance(document, dict) or len(canonical(document).encode()) > 100_000: raise Invalid("evidence exceeds bound")
        if {'evidence_id', 'execution_id', 'attempt_id', 'attempt_status'} & document.keys():
            raise Invalid("evidence cannot override program receipt")
        with self.session(True) as db:
            _, row = self._active(db, attempt_id, token)
            if document.get("scope") != json.loads(row["scope"]):
                raise Conflict("evidence scope mismatch")
            binding = json.loads(row["scope"])
            if document.get("status") == "ok" and binding["operation"] == "financial_summary":
                validate_financial_document(document, binding)
            from .research_partner.market_sources import MARKET_OPERATIONS, validate_market_document
            if document.get('status')=='ok' and binding['operation'] in MARKET_OPERATIONS:
                validate_market_document(document,binding)
            evidence_id = digest([attempt_id, document])
            gateway = getattr(self.core_store, "source_gateway", None)
            if gateway:
                from .data_plane.tasks import RESEARCH, blocked
                if not source_run or source_run is not gateway.current or blocked(self.core_store, db, row):
                    raise Invalid("缺少本次来源依据")
                source_run.check()
                from .data_plane.bound_jobs import resolve, check_sources
                target, trigger, _ = resolve(self.core_store,row["id"])
                if target:
                    check_sources(target,source_run.sources)
                    if trigger is not None and trigger != document:
                        raise Invalid("触发资料不一致")
                gateway.ledger.authorize(row["principal"],source_run.sources,target.actions if target else RESEARCH)
                if target and target.kind=="strategy":
                    from .strategies.sources import bind_attempt
                    bind_attempt(gateway.ledger,target,row["id"],attempt_id,evidence_id,document,source_run.sources)
                else:
                    gateway.ledger.bind(row["principal"],attempt_id,"attempt",evidence_id,source_run.sources,document)
            db.executions.add_evidence(evidence_id, attempt_id, canonical(document), self.clock())
            return {"evidence_id": evidence_id, **document}

    def evidence(self, principal, execution_id, *, chat=None, local=False):
        from .data_plane.history import permitted
        from .data_plane.mandate_reads import LOCAL, SESSION_ACTIONS
        actions = LOCAL if local and chat is None else SESSION_ACTIONS
        with self.session(write=chat is not None) as db:
            self._owned(db, principal, execution_id)
            return [{"evidence_id": r["id"], "attempt_id": r["attempt_id"], "attempt_status": r["attempt_status"],
                     **(permitted(self, principal, "attempt", r["id"], r["attempt_id"], r["document"],actions,chat=chat)
                        or {"status":"unavailable", "source_status":"unavailable"})} for r in db.executions.documents(execution_id)]

    def completed_evidence(self, principal, evidence_id):
        """Only export receipts admitted by the owner's current successful result."""
        with self.session() as db:
            row = admitted_research(db, principal, evidence_id)
        if row is None:
            return None
        from .data_plane.history import permitted
        document = permitted(self, principal, "attempt", evidence_id, row["attempt_id"], row["document"])
        if document is None:
            return None
        if document.get('status') != 'ok' or document.get('scope') != json.loads(row['scope']):
            return None
        return {**document, 'evidence_id': evidence_id, 'execution_id': row['execution_id'],
                'attempt_id': row['attempt_id'], 'attempt_status': 'succeeded'}

    def _committed(self, attempt, row, fingerprint):
        if attempt["result_hash"] != fingerprint:
            raise Conflict("result already committed with different content")
        if getattr(self.core_store, "source_gateway", None):
            return self._view(row)
        return json.loads(attempt["result_receipt"])

    def replay_program(self, principal, attempt_id, token):
        """同一快照核对执行凭据和原回执，重送不重新采集，也不升级成写事务。"""
        with self.session() as db:
            attempt, row = self._attempt(db, attempt_id, token)
            if row["principal"] != principal:
                raise PermissionError("wrong owner")
            if not attempt["result_hash"]:
                return None
            if json.loads(row["scope"]).get("kind") == "strategy":
                raise Conflict("strategy result requires domain validation")
            if not row["result"]:
                raise Conflict("result is no longer current")
            return self._committed(attempt, row, digest(json.loads(row["result"])))

    def finish(self, attempt_id, token, result, *, _strategy_validated=False):
        if not isinstance(result, dict) or result.get("status") not in ("succeeded", "failed"):
            raise Invalid("invalid execution result")
        encoded, fingerprint = canonical(result), digest(result)
        if len(encoded.encode()) > 100_000:
            raise Invalid("result too large")
        with self.session(True) as db:
            a, row = self._attempt(db, attempt_id, token)
            if json.loads(row["scope"]).get("kind") == "strategy" and not _strategy_validated:
                raise Conflict("strategy result requires domain validation")
            if a["result_hash"]:
                return self._committed(a, row, fingerprint)
            self._active(db, attempt_id, token)
            binding = json.loads(row["scope"])
            if ("scope" in result and result["scope"] != binding) or ("execution_id" in result and result["execution_id"] != row["id"]):
                raise Conflict("result binding mismatch")
            if result["status"] == "succeeded":
                evidence_ids = result.get("evidence_ids")
                if (result.get("execution_id") != row["id"] or result.get("scope") != json.loads(row["scope"])
                        or not isinstance(evidence_ids, list) or not evidence_ids or len(evidence_ids) > 20):
                    raise Conflict("result binding or evidence missing")
                text(result.get("summary"), "summary", 20000)
                inputs = []
                for evidence_id in evidence_ids:
                    text(evidence_id, "evidence id", 100)
                    found = db.executions.document(evidence_id, attempt_id)
                    if not found or json.loads(found[0]).get("status") != "ok":
                        raise Conflict("result references unavailable evidence")
                    gateway = getattr(self.core_store, "source_gateway", None)
                    if gateway:
                        from .data_plane.tasks import RESEARCH
                        from .data_plane.bound_jobs import resolve, check_sources
                        target, _, _ = resolve(self.core_store,row["id"])
                        proof = gateway.ledger.check(row["principal"],"attempt",evidence_id,
                            target.actions if target else RESEARCH,session=attempt_id,result=json.loads(found[0]))
                        from .data_plane.dependencies import inherited
                        uses = inherited(gateway.ledger,row["principal"],"attempt",evidence_id,attempt_id)
                        if target:
                            # A previous screening determines the strategy definition. It cannot
                            # satisfy the current agreement's price or calendar requirements.
                            check_sources(target,[s for s,_,_,f in uses if f!="strategy.selection"]
                                          if target.kind=="strategy" else proof)
                            if target.reference_id is not None:
                                from .data_plane.watch_inputs import baseline
                                inputs.extend((s,"calculation",("price",),"t_trade.reference_price")
                                              for s in baseline(self.core_store,target))
                        inputs.extend(uses)
                    if binding['operation'] == 'financial_summary':
                        validate_financial_document(json.loads(found[0]), binding)
                    from .research_partner.market_sources import MARKET_OPERATIONS, validate_market_document
                    if binding['operation'] in MARKET_OPERATIONS:
                        validate_market_document(json.loads(found[0]),binding)
                self._validate_judgements(result, set(evidence_ids), binding)
                if inputs:
                    gateway.ledger.bind_inputs(row["principal"],attempt_id,"execution",row["id"],inputs,result)
            else:
                text(result.get("error"), "error", 2000)
            db.executions.finish(result["status"], encoded, self.clock(), row["id"])
            # The initial receipt and a replay must see the same admitted evidence.
            # Set both statuses first, in the transaction that also saves the receipt.
            db.executions.finish_attempt(result["status"], fingerprint, attempt_id)
            receipt = self._view(self._owned(db, row["principal"], row["id"]))
            db.executions.save_result_receipt(canonical(receipt), attempt_id)
            if self.core_store is not None and db.jobs.has_execution(row["id"]):
                db.executions.enqueue_result(attempt_id, fingerprint, encoded)
            self._event(db, row["id"], "execution." + result["status"], {"attempt_id": attempt_id})
            return receipt

    @staticmethod
    def _validate_judgements(result, evidence_ids, binding):
        # 条件服务优先读取 contact_suggestion，两个入口都必须检查。
        for container in (result, result.get('contact_suggestion', {})):
            if not isinstance(container, dict):
                raise Invalid('invalid contact suggestion')
            judgements = container.get('judgements', {})
            if not isinstance(judgements, dict):
                raise Invalid('invalid judgements')
            for judgement in judgements.values():
                if not isinstance(judgement, dict) or not isinstance(judgement.get('judgement'), str) or judgement['judgement'] not in {'met', 'unmet', 'unknown'}:
                    raise Invalid('invalid research judgement')
                refs = judgement.get('evidence_refs', [])
                if not isinstance(refs, list) or any(not isinstance(ref, str) or ref not in evidence_ids for ref in refs):
                    raise Conflict('judgement references unbound evidence')
                if judgement['judgement'] != 'unknown' and not refs:
                    raise Conflict('definite judgement requires evidence')
                if binding['operation'] == 'financial_summary' and judgement['judgement'] != 'unknown':
                    raise Conflict('financial source unit and basis are unverified; judgement must be unknown')

    def cancel_job(self, principal, execution_id, *, reason="user_cancelled_job"):
        with self.session(True) as db:
            row = self._owned(db, principal, execution_id)
            if row['status'] not in ('queued','running'): return self._view(row)
            db.executions.cancel_attempts(execution_id)
            db.executions.cancel(self.clock(), execution_id)
            detail = {"superseded":"已有更新的有效资料","source_revoked":"资料源已停用或改约"}.get(reason,"用户停止本次验证")
            db.jobs.cancel_execution(detail, execution_id)
            self._event(db,execution_id,'execution.cancel',{'reason':reason})
            return self._view(self._owned(db,principal,execution_id))

    def cancel_bound(self, mandate_id):
        with self.session(True) as db:
            db.executions.cancel_bound_attempts(mandate_id)
            db.executions.cancel_bound(mandate_id, self.clock())
            db.jobs.cancel_mandate(mandate_id)
            db.strategies.cancel_bound(mandate_id, self.clock())

    def recover(self, *, abandoned=False):
        with self.session(True) as db:
            rows = db.executions.expired(self.clock(), int(abandoned))
            for row in rows:
                db.executions.interrupt(self.clock(), row["id"])
                db.executions.interrupt_attempt(row["attempt_id"])
                if getattr(self, 'core_store', None) is not None:
                    binding = db.jobs.execution_scope(row['id'])
                    if binding and not json.loads(binding['scope']).get('kind'):
                        result = {'status': 'failed', 'failure_code': 'execution_interrupted', 'error': '执行租约到期或运行中断；未形成完整结果，请先核对再决定是否重新执行。'}
                        db.executions.save_interruption(canonical(result), row['id'])
                        db.executions.enqueue_interruption(row['attempt_id'], digest(result), canonical(result))
                self._event(db, row["id"], "execution.interrupted", {"attempt_id": row["attempt_id"], "reason": "lease_expired"})
            if getattr(getattr(self,'core_store',None),'strategies',None):
                self.core_store.strategies.tasks.route()
            return len(rows)
