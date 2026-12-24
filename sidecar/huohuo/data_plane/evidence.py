"""Source receipts record only typed lineage. Caller owns the result and the transaction."""
from __future__ import annotations

import json

from ..contracts import Invalid
from ..execution import admitted_research, digest
from .contracts import ProviderUnavailableError
from .routing import recheck

SESSION_ACTIONS = ("query","model","session","evidence")
_UNAVAILABLE = "当前来源依据或使用范围已失效，请重新核对资料源"


def content_upstreams(inputs):
    # Several connections may relay the same content. Keep all dependencies for revocation.
    return sorted({source["upstream"] for source in inputs})


def limited(key, reason="SCOPE_UNKNOWN"):
    return {"status":"unavailable","evidence_id":key,"data":{},"reason":reason,
            "error":"当前资料不能交给模型或留在会话中，请在设置的资料源中核对使用范围。"}


class SourceLedger:
    def __init__(self,registry):
        self.registry = registry
        self.store = registry.store


    def adopt(self,principal,source):
        self.store.repositories.evidence.adopt(principal, digest(source), source["execution_id"], self.registry._now_iso())

    def authorize(self, principal, sources, actions, *, recipient="",fields=None,profile="personal"):
        if not sources:
            raise Invalid("没有可核实的数据依据")
        for source in sources:
            if not self.store.repositories.evidence.adopted(principal, digest(source), source.get("execution_id")):
                raise Invalid(_UNAVAILABLE)
            try:
                recheck(self.registry,principal,source,actions,profile=profile,recipient=recipient,fields=fields)
                if "session" in actions:
                    c = self.registry.connections.get(principal,source["connection_id"],profile)
                    # DSH can switch providers or restore context without a sidecar callback.
                    if "recipients" in c.scope or "expires_at" in c.scope:
                        raise Invalid(_UNAVAILABLE)
            except ProviderUnavailableError:
                raise Invalid(_UNAVAILABLE) from None

    def bind(self,principal,session,kind,object_id,sources,result,*,role="value",fields=(),formula="",profile="personal"):
        inputs = [(source,role,fields,formula) for source in sources]
        self.bind_inputs(principal,session,kind,object_id,inputs,result,profile=profile)

    def bind_inputs(self,principal,session,kind,object_id,inputs,result,*,profile="personal"):
        from .dependencies import bind
        bind(self,principal,session,kind,object_id,inputs,result,profile)

    def rows(self,principal,kind,object_id,session=None):
        from .dependencies import members
        return members(self.store.repositories,principal,kind,object_id,session)

    def check(self,principal,kind,object_id,actions,*,session=None,result=None,recipient="",fields=None):
        rows = self.rows(principal,kind,object_id,session)
        if result is not None and any(r["result_digest"] != digest(result) for r in rows):
            raise Invalid("依据与结果已不一致")
        if fields is not None and any(set(fields)-set(json.loads(r["fields_json"])) for r in rows):
            raise Invalid("请求超出已核实的字段范围")
        sources = [json.loads(r["reference_json"]) for r in rows]
        self.authorize(principal,sources,actions,recipient=recipient,fields=fields)
        return sources

    def affected(self,principal,connection_id,fields=(),*,market=None,symbol=None,trade_date=None,source_version=None):
        """Internal dependency lookup. Settings and chat additionally check visibility and ownership."""
        from .revisions import match
        with self.store.read_snapshot():
            rows = self.store.repositories.evidence.uses_by_connection(principal, connection_id)
            return sorted({(r["kind"],r["object_id"]) for r in rows if match(
                r,json.loads(r["reference_json"]),fields,market,symbol,trade_date,source_version)})

    def delivery_ids(self,principal,session,ids,kind):
        if kind in ("model_analysis", "report"):
            # The host may include every earlier turn. A caller-supplied subset cannot remove inputs.
            from .dependencies import session_ids
            used = session_ids(self.store.repositories,principal,session,"tool")
            ids = list(dict.fromkeys([*ids,*used]))
        if not ids and kind != "report":
            raise Invalid("请先获取本对话可交付的研究依据")
        return ids

    def _research_inputs(self,principal,eid,supplied):
        """Recheck the accepted attempt and every dependency of the completed research."""
        from .history import verified_execution
        actions = ("evidence","report")
        self.check(principal,"attempt",eid,actions)
        row = admitted_research(self.store.repositories,principal,eid)
        if not row:
            raise Invalid("研究结果没有采用这份依据")
        attempt = row["attempt_id"]
        body = json.loads(row["document"])
        inputs = self.check(principal,"attempt",eid,actions,session=attempt,result=body)
        original,_ = verified_execution(self,principal,row["execution_id"],attempt,actions)
        inputs.extend(original)
        if supplied is not None:
            expected = {**body, "evidence_id":eid, "execution_id":row["execution_id"],
                        "attempt_id":attempt, "attempt_status":"succeeded"}
            if digest(expected) != digest(supplied[eid]):
                raise Invalid("研究依据与执行回执不一致")
        return inputs

    def plan(self,principal,session,kind,ids,columns):
        from .report_inputs import plan
        return plan(self,principal,session,kind,ids,columns)

    def delivery(self,principal,session,delivery,sources=None,*,notes=False):
        from .report_inputs import verify
        return verify(self,principal,session,delivery,sources,notes=notes)

    def contexts(self, principal, session):
        from .dependencies import session_ids
        return session_ids(self.store.repositories,principal,session,"context")

    def published(self,principal,artifact_id,manifest):
        self.store.repositories.evidence.publish(principal, artifact_id, digest(manifest), self.registry._now_iso())

    def download(self,principal,artifact_id,manifest):
        record = self.store.repositories.evidence.delivery(principal, artifact_id)
        if not record or record[0] != digest(manifest):
            raise Invalid("该成果缺少可复核的交付依据，请重新生成")
        self.delivery(principal,manifest["session"],manifest["delivery"])
