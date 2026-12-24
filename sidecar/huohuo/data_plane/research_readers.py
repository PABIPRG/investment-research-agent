"""Only fixed program-selected research readers may run in an isolated adapter."""
from __future__ import annotations

from datetime import datetime, timezone

from .contracts import DataPlaneError, DataRequest, DataResponse, ProviderUnavailableError

# Checked against the installed SDK. The subprocess also checks every actual destination.
FUNCTIONS = {
    "eastmoney": (
        "bond_zh_cov", "bond_zh_cov_info", "fund_portfolio_hold_em", "fund_open_fund_info_em",
        "stock_individual_fund_flow", "stock_sector_fund_flow_rank", "stock_jgdy_tj_em",
        "stock_restricted_release_detail_em", "stock_lhb_detail_em", "stock_zh_a_gdhs_detail_em",
        "stock_fhps_detail_em", "stock_yjyg_em", "stock_yjkb_em", "stock_research_report_em",
        "stock_info_global_em", "stock_zh_a_spot_em", "forex_spot_em", "futures_inventory_em",
    ),
    "sina": (
        "stock_zh_index_spot_sina", "stock_zh_index_daily", "stock_zh_a_minute",
        "fund_etf_category_sina", "fund_etf_hist_sina", "futures_main_sina", "index_stock_cons",
    ),
    "ths": ("stock_zyjs_ths", "stock_board_industry_summary_ths", "stock_board_industry_name_ths",
            "stock_board_concept_name_ths", "stock_fund_flow_concept", "stock_fund_flow_industry"),
    "mainland": ("stock_margin_detail_sse", "stock_margin_detail_szse"),
    "csindex": ("index_stock_cons_csindex", "stock_zh_index_hist_csindex"),
    "cninfo": ("stock_ipo_summary_cninfo",),
    "cls": ("stock_info_global_cls",),
    "legu": ("stock_market_activity_legu", "stock_index_pe_lg", "stock_a_ttm_lyr"),
    "chinabond": ("bond_china_yield",),
    "baidu": ("stock_zh_valuation_baidu",),
    "cctv": ("news_cctv",),
}
READERS = {func: ("research_table", "CN", source) for source, funcs in FUNCTIONS.items() for func in funcs}
READERS["stock_hk_daily"] = ("hk_quote", "HKEX", "sina")


def table(ctx, function, kwargs):
    from ..research_entities.toolbox.context import ToolUnavailable
    if function not in READERS:
        raise ToolUnavailable("该资料入口尚未核实可用来源，未请求外部接口")
    cap, market, source = READERS[function]
    try:
        response = ctx.data_plane_gateway.fetch(DataRequest(
            cap, principal=ctx.data_plane_principal, market=market, upstream=source,
            symbol=str(kwargs.get("symbol") or "") or None,
            params={"function": function, "kwargs": kwargs}))
    except (DataPlaneError, ProviderUnavailableError) as exc:
        raise ToolUnavailable("请核对该资料的来源、额度和使用范围") from exc
    import pandas as pd
    return pd.DataFrame.from_records(response.records)


def read(provider, request):
    function = request.params.get("function")
    if READERS.get(function) != (request.capability, request.market, request.upstream):
        raise ProviderUnavailableError("资料入口与已选择来源不匹配", code="SOURCE_CHANGED")
    rows = provider._call(function, request.params["kwargs"])
    return DataResponse(provider.meta.provider_id, provider.meta.tier, request.capability, rows,
                        symbol=request.symbol, source_endpoint=request.upstream + ":" + function,
                        currency="HKD" if request.market == "HKEX" else "CNY",
                        timezone="Asia/Hong_Kong" if request.market == "HKEX" else "Asia/Shanghai",
                        observed_at=datetime.now(timezone.utc).isoformat())
