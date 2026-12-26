"""Connection identity and revisions on the registry's existing SQLite transaction."""
from __future__ import annotations

import json
import threading
import uuid
from dataclasses import replace

from ..contracts import Invalid, canonical
from ..execution import Conflict, digest
from .config import is_configured
from .contracts import CAPABILITIES
from .policy import (KEY, MARKETS, PROFILE, SCOPE_VERSION, UPSTREAMS, Connection,
                     checked_scope, upstreams)


def _check_key(value):
    if not isinstance(value, str) or not KEY.fullmatch(value):
        raise Invalid("操作编号或连接编号无效")
    return value


def _check_revision(body, revision):
    if type(body.get("expected_revision")) is not int or body["expected_revision"] != revision:
        raise Conflict("来源设置已改变，请刷新后重新确认")


class ConnectionCatalog:
    def __init__(self, registry):
        self.registry = registry
        self.store = registry.store
        # Live, one-off executions have no subscription. Keep only their identity
        # until the gateway context closes, never a request, secret or response.
        self._running = {}
        self._run_lock = threading.RLock()

    def track(self, run, account):
        if run.approved:
            return
        key = (account.principal,account.connection_id,run.execution_id)
        with self._run_lock:
            self._running[key] = run.owner or ("request/"+run.execution_id)

    def release(self, run):
        with self._run_lock:
            for key in [k for k in self._running if k[2] == run.execution_id]:
                self._running.pop(key,None)

    def running(self, principal, cid):
        with self._run_lock:
            return {key[2]:value for key,value in self._running.items() if key[:2] == (principal,cid)}


    def _row(self, principal, cid):
        return self.store.repositories.sources.account(principal, cid)

    def _recheck(self, principal, *, cid=None, upstreams=()):
        """Invalidate in-flight checks and skip the interval once, for affected owners only."""
        rows = self.store.repositories.agreements.tracked(principal)
        for key, bindings in rows:
            routes = (b[k] for b in json.loads(bindings) for k in ("primary","backup") if k in b)
            def affected(ref):
                return (ref["connection_id"] == cid or ref["upstream"] in upstreams
                        or (cid == "cninfo" and ref["upstream"] == "cninfo"))
            if not any(affected(ref) for ref in routes):
                continue
            if getattr(self.store,"source_gateway",None):
                from .comparisons import invalidate_affected
                invalidate_affected(self.store,principal,key,affected)
            self.store.repositories.discovery.discard_target_leases(principal, key)
            self.store.repositories.discovery.request_recheck(principal, key)

    def alias_meta(self, principal, cid):
        row = self._row(principal, cid)
        if not row or row["removed"] or row["adapter_id"] == cid:
            return None
        meta = self.registry.get_meta(row["adapter_id"], principal)
        return replace(meta, provider_id=cid, display_name=row["name"], default_enabled=False) if meta else None

    def bump(self, principal, cid, *, credentials=False, removed=False):
        """Called by every legacy mutator too, in its original transaction."""
        from .recovery import changed
        self._recheck(principal,cid=cid)
        changed(self.store)
        self.store.repositories.sources.bump_revision(principal, cid, cid, int(credentials), int(removed), self.registry._now_iso())
        if credentials or removed:
            self.store.repositories.sources.clear_health(principal, cid)
            # Replacing an account cannot inherit the former account's grants.
            self.store.repositories.sources.reset_scope(principal, cid)

    def get(self, principal, cid, profile="personal"):
        _check_key(cid)
        row = self._row(principal, cid)
        if (row and row["removed"]) or (row["profile"] if row else "personal") != profile:
            raise Invalid("连接不存在")
        meta = self.registry.get_meta(cid, principal)
        if meta is None:
            raise Invalid("连接不存在")
        pref = self.store.repositories.sources.preference(principal, cid)
        config, version = self.registry._stored_config(principal, cid)
        try:
            scope = checked_scope(json.loads(row["scope_json"])) if row else {}
        except (Invalid, TypeError, ValueError):
            scope = None
        if row and row["name"]:
            meta = replace(meta, display_name=row["name"])
        # A configurable gateway is part of the approved route. Rotating a
        # token alone must not change it. Never carry the address in the plan.
        endpoint = next((config.get("endpoint") or spec.default for spec in meta.config_schema
                         if spec.key == "endpoint"),None)
        return Connection(
            principal, profile, cid, row["adapter_id"] if row else cid, meta, row["revision"] if row else 1,
            row["scope_revision"] if row else 0, version, scope,
            bool(pref["enabled"]) if pref else self.registry.default_enabled(meta), is_configured(meta, config),
            pref["priority"] if pref else meta.default_priority, self.registry.epoch,
            digest(endpoint) if endpoint else "")

    def accounts(self, principal, profile="personal"):
        ids = [m.provider_id for m in self.registry.metas(principal)] if profile == "personal" else []
        ids.extend(row[0] for row in self.store.repositories.sources.account_ids(principal, profile))
        return sorted([self.get(principal, cid, profile) for cid in ids], key=lambda c: (c.priority, c.connection_id))

    def upstream_state(self, principal, profile, upstream):
        row = self.store.repositories.sources.upstream(principal, profile, upstream)
        return (bool(row[0]), row[1]) if row else (True, 0)

    def routes(self, principal, profile):
        return [{**dict(row), "connections": json.loads(row["connections_json"])}
                for row in self.store.repositories.sources.routes(principal, profile)]

    def pending_review(self, account):
        return bool(account.epoch and (
            not self._row(account.principal, account.connection_id)
            or self.store.repositories.sources.pending_review(account.principal, account.connection_id)))

    def _view_account(self, account):
        from .verification import coverage
        p, cid = account.principal, account.connection_id
        view = self.registry._provider_view(p, account.meta)
        now = self.registry._clock()
        scope = account.scope or {}
        status = "error" if account.scope is None else (
            "expired" if now >= scope.get("expires_at", float("inf")) else
            "not_started" if now < scope.get("starts_at", 0) else "active")
        if self.pending_review(account):
            status = "restored"
        checks = []
        entries = coverage(self,account)
        for row in self.store.repositories.sources.verifications(p, cid):
            _, rev = self.upstream_state(p, account.profile, row["upstream"])
            details = json.loads(row["details"])
            entry = next((s for s in entries if s["upstream"] == row["upstream"] and
                          s["capability"] == row["capability"] and s["market"] == row["market"]),None)
            stale = (rev != row["upstream_revision"] or row["revision"] != account.revision
                     or not entry or details.get("direct_revision") != entry["direct_revision"]
                     or status != "active" or not entry["upstream_enabled"])
            checks.append({"market": row["market"], "capability": row["capability"], "upstream": row["upstream"],
                           "checked_at": row["checked_at"], "status": "stale" if stale else row["status"],
                           "details": details})
        history = []
        for r in self.store.repositories.sources.attempts(p, account.profile, cid):
            item = {k:r[k] for k in ("execution_id","market","capability","upstream","status","reason","created_at")}
            if r["expected"] is not None:
                item["quality"] = {"expected":r["expected"],"accepted":r["accepted"],"rejected":r["rejected"],
                                   "reason":r["quality_reason"]}
            history.append(item)
        return {**view, "connection_id": cid, "adapter_id": account.adapter_id, "profile": account.profile,
                "revision": account.revision, "scope_revision": account.scope_revision,
                "credential_revision": account.credential_revision, "scope": scope,
                "scope_status": status, "policy_version": SCOPE_VERSION,
                "basis": scope.get("basis", "user" if scope else "personal_default" if account.profile == "personal" else "unknown"),
                "rights": account.rights("CN", "", ""), "checks": checks, "history": history,
                "coverage": entries,
                "removable": cid != account.adapter_id or account.meta.provider_kind == "http_custom",
                "dependencies": self.dependencies(p,cid,account.profile),
                "sources": {c: list(upstreams(account.adapter_id, c)) for c in account.meta.capabilities}}

    def view(self, principal, profile="personal"):
        from .tasks import waiting
        with self.store.read_snapshot():
            accounts = self.accounts(principal, profile)
            return {"connections": [self._view_account(item) for item in accounts],
                    "pending": waiting(self.store,principal) if profile == "personal" else None,
                    "routes": [{k: v for k, v in r.items() if k != "connections_json"}
                               for r in self.routes(principal, profile)],
                    "upstreams": [{"upstream": up, "enabled": state[0], "revision": state[1]}
                                  for up in UPSTREAMS for state in [self.upstream_state(principal, profile, up)]]}

    def replay(self, principal, body, profile):
        key = _check_key(body.get("request_id"))
        row = self.store.repositories.sources.operation(principal, key)
        if row:
            if row[0] != digest([profile, body]):
                raise Conflict("操作编号已用于其他变更")
            return json.loads(row[1])
        return None

    def save_receipt(self, principal, body, profile, receipt):
        self.store.repositories.sources.save_operation(
            principal, body["request_id"], digest([profile, body]), canonical(receipt),
            self.registry._now_iso(),
        )
        return receipt

    def command(self, principal, body, *, profile="personal"):
        if not isinstance(profile, str) or not PROFILE.fullmatch(profile) or not isinstance(body, dict):
            raise Invalid("使用配置无效")
        with self.store.transaction():
            prior = self.replay(principal, body, profile)
            if prior is not None:
                return prior
            action = body.get("action")
            fields = set(body) - {"request_id", "action"}
            if action == "upstream":
                result = self._set_upstreams(principal, profile, body, fields)
            elif action == "route" and fields == {"market","capability","mode","connections","expected_revision"}:
                result = self._route(principal, profile, body)
            elif action == "remove" and fields == {"connection_id","expected_revision"}:
                cid = body["connection_id"]
                c = self.get(principal,cid,profile)
                _check_revision(body,c.revision)
                self.check_removal(principal,cid,profile)
                if c.meta.provider_kind == "http_custom" and cid == c.adapter_id:
                    self.registry.delete_custom_provider(principal,cid)
                elif c.adapter_id != cid:
                    self.store.repositories.sources.remove_account(principal, cid)
                    self.bump(principal,cid,removed=True)
                else:
                    raise Invalid("内置连接可以停用，不能移除")
                result = {"connection_id":cid,"revision":c.revision + 1,"removed":True}
            elif action in ("add", "update"):
                result = self._save(principal, profile, body, fields)
            else:
                raise Invalid("来源操作或字段无效")
            if action in ("route", "upstream"):
                from .recovery import changed
                changed(self.store)
            result.update(action=action, request_id=body["request_id"])
            # One operation receipt, one audit entry per independently versioned source.
            for change in result.get("upstreams", [result]):
                self.registry._audit(principal, "connection_" + action, change.get("connection_id"), change["revision"],
                                     canonical({"profile": profile, "actor": principal, "action": action,
                                                "request_id": body["request_id"], **change}))
            return self.save_receipt(principal, body, profile, result)

    def _set_upstreams(self, principal, profile, body, fields):
        enabled = body.get("enabled")
        if fields == {"upstream", "enabled", "expected_revision"} and type(enabled) is bool:
            items = [dict(upstream=body["upstream"], expected_revision=body["expected_revision"])]
        elif fields == {"upstreams", "enabled"} and enabled is False:
            items = body["upstreams"]
            if not isinstance(items, list) or not 2 <= len(items) <= len(UPSTREAMS):
                raise Invalid("请选择要屏蔽的多个来源")
        else:
            raise Invalid("来源操作或字段无效")

        # Check the entire selection before invalidating any ongoing work.
        revisions = {}
        for item in items:
            if not isinstance(item, dict) or set(item) != {"upstream", "expected_revision"}:
                raise Invalid("来源字段无效")
            key = item["upstream"]
            if not isinstance(key, str) or key not in UPSTREAMS or key in revisions:
                raise Invalid("来源无效或重复")
            active, rev = self.upstream_state(principal, profile, key)
            _check_revision(item, rev)
            if len(items) > 1 and not active:
                raise Conflict("所选来源已被屏蔽，请刷新后重新确认")
            revisions[key] = rev + 1

        changes = []
        for key, revision in revisions.items():
            self.store.repositories.sources.set_upstream(principal, profile, key, int(enabled), revision, self.registry._now_iso())
            changes.append({"upstream": key, "revision": revision})
        if profile == "personal":
            # A task may reference more than one selected source. Recheck its final state once.
            self._recheck(principal, upstreams=set(revisions))
        return changes[0] if len(changes) == 1 else {"upstreams": changes, "count": len(changes)}

    def dependencies(self, principal, cid, profile):
        return [{"market":r["market"],"capability":r["capability"],"mode":r["mode"]}
                for r in self.routes(principal,profile) if cid in r["connections"]]

    def shared(self, principal, adapter_id, *, exclude=None):
        return [r[0] for r in self.store.repositories.sources.shared_accounts(principal, adapter_id, exclude or adapter_id)]

    def check_removal(self, principal, cid, profile="personal"):
        if self.dependencies(principal,cid,profile):
            raise Conflict("此连接仍被取数偏好引用，请先调整对应市场的来源")
        if profile == "personal":
            from .source_impact import has_dependencies
            if has_dependencies(self.registry,principal,cid):
                raise Conflict("请在移除预览中处理仍在使用此连接的任务")

    def _route(self, p, profile, body):
        from .policy import markets_for
        market, cap, ids, mode = (body[k] for k in ("market","capability","connections","mode"))
        if (market not in MARKETS or cap not in CAPABILITIES or mode not in ("auto","prefer","only")
                or not isinstance(ids, list) or not all(isinstance(i, str) for i in ids)
                or len(ids) > 32 or len(set(ids)) != len(ids) or (mode == "auto") != (not ids)):
            raise Invalid("来源偏好无效")
        for cid in ids:
            c = self.get(p, cid, profile)
            if cap not in c.meta.capabilities or not any(market in markets_for(c.adapter_id,cap,up)
                    for up in upstreams(c.adapter_id,cap)):
                raise Invalid("所选连接不提供该资料")
        rev = next((r["revision"] for r in self.routes(p, profile)
                    if (r["market"],r["capability"]) == (market,cap)), 0)
        _check_revision(body, rev)
        self.store.repositories.sources.set_route(
            principal=p,
            profile=profile,
            market=market,
            capability=cap,
            mode=mode,
            connections_json=canonical(ids),
            revision=rev+1,
            updated_at=self.registry._now_iso(),
        )
        return {"market": market, "capability": cap, "revision": rev+1}

    def _save(self, p, profile, body, fields):
        new = body["action"] == "add"
        keys = {"name", "enabled", "priority", "scope", "config"}
        identity = {"adapter_id","name"} if new else {"connection_id","expected_revision"}
        if fields - keys - identity or not identity <= fields or not fields & keys:
            raise Invalid("请核对连接字段")
        name = body.get("name", "")
        if "name" in body and (not isinstance(name,str) or not 1 <= len(name.strip()) <= 60
                               or any(ord(c) < 32 for c in name)):
            raise Invalid("请填写 1 到 60 字的连接名称")
        if new:
            adapter = _check_key(body["adapter_id"])
            meta = self.registry.get_meta(adapter, p)
            if (meta is None or meta.provider_kind not in ("builtin","http_custom")
                    or adapter.startswith("conn_") or adapter=="directory"):
                raise Invalid("请选择已有适配器或自定义接口")
            cid = "conn_" + uuid.uuid4().hex
            self.store.repositories.sources.create_account(p, cid, profile, adapter, name.strip(), self.registry._now_iso())
        else:
            cid = body["connection_id"]
            account = self.get(p,cid,profile)
            _check_revision(body, account.revision)
            # Re-saving an unchanged form is still a receipted operation.
            # It must not invalidate adopted evidence or restart active watches.
            if name.strip() == account.meta.display_name:
                fields.discard("name")
            if type(body.get("priority")) is int and body["priority"] == account.priority:
                fields.discard("priority")
        if "config" in body:
            self.registry.save_config(p,cid,body["config"])
        if new or {"enabled","priority"} & fields:
            update = {k: body[k] for k in ("enabled","priority") if k in fields}
            if new:
                update.setdefault("enabled", False)
            self.registry.update_preferences(p, [{"provider_id": cid, **update}])
        if "scope" in fields or ("name" in fields and not new):
            updated_at = self.registry._now_iso()
            new_name = name.strip() if "name" in fields else None
            new_scope = None
            if "scope" in body:
                scope = checked_scope(body["scope"])
                if profile == "personal" and scope.get("basis") == "contract":
                    raise Invalid("个人设置不能声明企业合同")
                new_scope = canonical(scope)
            self.bump(p, cid)
            self.store.repositories.sources.update_account(p, cid, updated_at, new_name, new_scope)
        current = self.get(p,cid,profile)
        return {"connection_id": cid, "revision": current.revision,
                "scope_revision": current.scope_revision, "enabled": current.enabled}
