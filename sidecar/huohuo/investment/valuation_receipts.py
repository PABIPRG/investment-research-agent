"""Ephemeral display, explicit versioned save. A restart invalidates unsaved views."""
from __future__ import annotations

import hmac
import json
from datetime import datetime,timezone

from ..contracts import Invalid,canonical
from ..data_plane.policy import KEY
from ..execution import Conflict,digest
from .valuation import account_view, summary_sources


def _signature(service,principal,body):
    return hmac.digest(service._valuation_secret,canonical([principal,body]).encode(),"sha256").hex()


def preview(service,principal,market,facts,*,chat=False):
    gateway = market.gateway
    actions = ("compute","model","session","evidence") if chat else ("compute",)
    with gateway.execution(budget=20,actions=actions) as run:
        result = account_view(facts,market,chat=bool(chat))
        if not run.sources:
            return result
        run.check()
        with (service.store.transaction() if chat else service.store.read_snapshot()):
            if service.read(principal)["version"] != facts["version"]:
                raise Conflict("持仓已更新，请重新查看估值")
            gateway.ledger.authorize(principal,run.sources,("query","local",*actions))
            if chat:
                if not isinstance(chat, str):
                    raise Invalid("账户查询需要当前对话")
                gateway.ledger.bind(principal,chat,"context",run.execution_id,run.sources,result,
                                    formula="account_summary")
                return result
            if result["market_value"]["status"] != "ok":
                return result
            try:
                gateway.ledger.authorize(principal,run.sources,("evidence","derived"))
            except Invalid:
                return result
            summary = {k:result[k] for k in ("market_value","daily_pnl","observed_at","sources","coverage")}
            summary["sources"] = summary_sources(result["sources"])
            # Carry the exact serialization through both JS hops: 100.0 otherwise becomes 100.
            body = canonical({"version":facts["version"],"summary":summary,"inputs":run.sources,
                              "expires_at":int(gateway.registry._clock())+120})
            result["save_ticket"] = {"payload":body,"signature":_signature(service,principal,body)}
            return result


def save(service,principal,market,body):
    if not isinstance(body,dict) or set(body) != {"request_id","ticket"}:
        raise Invalid("请使用当次估值的保存凭证")
    request_id,ticket = body["request_id"],body["ticket"]
    if (not isinstance(request_id,str) or not KEY.fullmatch(request_id) or not isinstance(ticket,dict)
            or set(ticket) != {"payload","signature"} or not isinstance(ticket["payload"],str)):
        raise Invalid("无效的估值请求")
    gateway = market.gateway
    fingerprint = digest(ticket)
    with service.store.transaction():
        db = service.store.repositories
        row = db.investment.valuation(principal, request_id, fingerprint)
        if row:
            if row["ticket_digest"] != fingerprint:
                raise Conflict("同一操作不能更换估值依据")
            return {"valuation_id":row["valuation_id"],"fact_version":row["fact_version"],"saved_at":row["created_at"]}
        signature = ticket.get("signature")
        if (not isinstance(signature,str) or not signature.isascii() or
                not hmac.compare_digest(signature,_signature(service,principal,ticket["payload"]))):
            raise Invalid("估值凭证不适用，请刷新持仓")
        payload = json.loads(ticket["payload"])
        if gateway.registry._clock() >= payload["expires_at"]:
            raise Invalid("估值已过期，请刷新持仓")
        if service.read(principal)["version"] != payload["version"]:
            raise Conflict("持仓已更新，请重新查看估值")
        gateway.ledger.authorize(principal,payload["inputs"],("query","local","compute","evidence","derived"))
        valuation_id = digest([principal,fingerprint])
        saved = datetime.now(timezone.utc).isoformat()
        db.investment.save_valuation(
            principal=principal,
            request_id=request_id,
            valuation_id=valuation_id,
            fact_version=payload["version"],
            ticket_digest=fingerprint,
            summary=canonical(payload["summary"]),
            created_at=saved,
        )
        gateway.ledger.bind(principal,"","valuation",valuation_id,payload["inputs"],payload["summary"],
                            role="calculation",fields=("price","previous_close","as_of"),formula="portfolio_market_value_v1")
        return {"valuation_id":valuation_id,"fact_version":payload["version"],"saved_at":saved}
