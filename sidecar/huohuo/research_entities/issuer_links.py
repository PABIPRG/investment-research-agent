"""Derive a counterpart for the current company's filings only; never mint a second receipt."""
from dataclasses import replace
import re
from urllib.parse import parse_qs, urlsplit

from ..data_plane.contracts import DataRequest
from ..data_plane.routing import plan
from ..execution import digest
from .market_directory import AH_ISINS, AH_LINKS, SOURCES
from .models import EntityInstance
from .research_scope import turn_scope
from .security_search import cached_name
from .toolbox.handlers.listed_equity import disclosure_code, market_of
from .toolbox.helpers import entity_code


def eligible_call(call):
    if turn_scope() != "issuer" or len(call.entities) != 1 or call.params.get("cursor"):
        return False
    entity = call.entities[0]
    return (entity.entity_type_code in ("ENTITY_01_01","ENTITY_02_01")
            and entity.identifiers.get("exchange") in ("SSE","SZSE","HKEX")
            and getattr(call.ctx, "data_plane_gateway", None) is not None)


def _request(call, market, cap, upstream, **kwargs):
    return DataRequest(cap, market=market, principal=call.ctx.data_plane_principal,
                       asset_class="hk_stock" if market=="HKEX" else "a_share", upstream=upstream, **kwargs)


def _permitted(gateway, req):
    run = gateway.current
    if not run or run.approved:
        return False
    return bool(plan(gateway.registry, replace(req, actions=tuple(dict.fromkeys((*req.actions,*run.actions))),
                     connection_ids=run.connection_ids, allowed_upstreams=run.allowed_upstreams))[0])


def _matches_names(row, alias, expected=None):
    if row["exchange"] == "HKEX":
        return (expected is None or row["name"].upper() == expected) and bool(
            re.fullmatch(r"CNE[A-Z0-9]{9}", row["attributes"].get("isin", "")))
    def compact(value):
        return re.sub(r"\s|-", "", value).casefold()
    return compact(row["name"]) == compact(alias) and (not expected or compact(expected)==compact(alias))


def matching_filings(rows, issuer):
    """An explicit issuer on a filing must agree with the directory used for the pair."""
    for row in rows:
        if row.get("orgId") is not None and str(row["orgId"]) != issuer:
            return False
        try:
            url = row.get("公告链接") or row.get("url") or ""
            query = parse_qs(urlsplit(url).query, keep_blank_values=True, max_num_fields=50)
        except (ValueError, TypeError, AttributeError):
            return False
        if "orgId" in query and query["orgId"] != [issuer]:
            return False
    return True


def resolve_link(call, primary, capability):
    """Preflight the actual complementary capability before even reading a foreign directory."""
    gateway = call.ctx.data_plane_gateway
    run = gateway.current
    entity, = call.entities
    market = market_of(entity)
    other = "HKEX" if market=="CN" else "CN"
    code = disclosure_code(entity,entity_code(entity))
    if market == "HKEX" and not str(entity.attributes.get("isin","")).startswith("CNE"):
        return "unpaired", None, None
    window = ({"start_date":primary.data["start_date"], "end_date":primary.data["end_date"]}
              if capability == "announcements" else {"end_date":primary.data["as_of"]})
    req = _request(call,other,capability,"cninfo" if capability=="announcements" else "eastmoney",**window)
    original = _request(call,market,"issuer_directory","cninfo",symbol=code)
    peer = _request(call,other,"issuer_directory","cninfo")
    listing = DataRequest("security_directory",principal=original.principal,market=other,
                          asset_class="hk_stock" if other=="HKEX" else "a_share",
                          actions=("directory","query","local"),upstream="hkex" if other=="HKEX" else "mainland")
    if not all(_permitted(gateway, probe) for probe in (req,original,peer,listing)):
        return "restricted", None, None
    if not callable(getattr(run, "confirmed_entity", None)):
        return "unverified", None, None
    receipt = run.confirmed_entity(entity.entity_id)
    if not receipt.get("identity_version") or not receipt.get("expires_at"):
        return "unverified", None, None
    current = gateway.fetch(original).records
    if not current or current[0]["exchange"] != entity.identifiers["exchange"]:
        return "unverified", None, None
    own, = current
    if capability == "announcements" and not matching_filings(primary.data.get("records", []), own["issuer"]):
        return "unverified", None, None
    if market == "CN" and entity.entity_type_code == "ENTITY_01_01" and not _matches_names(
            {"name":entity.canonical_name,"exchange":own["exchange"]},own["name"]):
        return "unverified", None, None
    run.confirmed_entity(entity.entity_id)
    linked = gateway.fetch(replace(peer, params={"issuer":own["issuer"]})).records
    if not linked:
        return "unpaired", None, None
    target, = linked
    if target["issuer"] != own["issuer"]:
        return "unverified", None, None
    a,h = (own,target) if market=="CN" else (target,own)
    reviewed = AH_LINKS.get(h["code"])
    if (any(a["code"] == info[1] and h["code"] != hk for hk, info in AH_LINKS.items())
            or reviewed and (a["code"],a["name"],a["exchange"]) != reviewed[1:]):
        return "unverified", None, None
    expires = min(own["expires_at"],target["expires_at"],receipt["expires_at"])
    if expires <= gateway.registry._clock():
        return "unverified", None, None
    run.confirmed_entity(entity.entity_id)
    check = gateway.fetch(replace(listing, symbol=target["code"]))
    expires = min(expires,check.raw_meta["expires_at"])
    row, = check.records
    prior = cached_name(target["code"],entity_id=row["entity_id"],include_conflicts=True)
    if (row["exchange"] != target["exchange"] or row["code"] != target["code"]
            or prior and (not prior["usable_for_confirmation"] or prior["instrument_key"] != row["instrument_key"]
                          or prior["attributes"].get("isin") != row["attributes"].get("isin"))
            or not _matches_names(row, target["name"], reviewed[0] if reviewed and other=="HKEX" else None)):
        return "unverified", None, None
    isin = row["attributes"].get("isin") if other=="HKEX" else entity.attributes.get("isin")
    if (reviewed and AH_ISINS[h["code"]] != isin or not re.fullmatch(r"CNE[A-Z0-9]{9}",isin or "")
            or expires <= gateway.registry._clock()):
        return "unverified", None, None
    run.confirmed_entity(entity.entity_id)
    relation = {"issuer_id":"cninfo:"+own["issuer"], "instruments":[a["exchange"]+":"+a["code"],"HKEX:"+h["code"]],
                "h_isin":isin, "selected":receipt["instrument_key"],
                "sources":[a["url"],h["url"], SOURCES["HKEX"][1] if other=="HKEX" else "沪深在市股票名录"],
                "version":digest([a["code"],h["code"],own["issuer"],isin,row["identity_version"],receipt["identity_version"]]),
                "listing_checked_at":check.raw_meta["listing_checked_at"],
                "checked_at":max(own["checked_at"],target["checked_at"]), "expires_at":expires}
    linked = EntityInstance(entity_id=row["entity_id"],entity_type_code="ENTITY_01_01",canonical_name=row["name"],
                            identifiers=row["identifiers"],attributes=row["attributes"],source="本次公司披露联读")
    return "verified", linked, relation
