"""Controlled reader shared by download and integrated browser checks."""
from unittest.mock import patch

from huohuo.data_plane import DataRequest
from huohuo.research_entities.toolbox.registry import HANDLERS
from huohuo.research_entities.toolbox.contracts import ToolResult
from source_fixtures import grant


def scan(params, *, upstream):
    assert upstream == 'eastmoney'
    return {"status":"ok","data":{"items":[
        {'code':'000001','name':'平安银行','price':12.3,'cost':None,'rate':0.08,'date':'2026-10-29','note':'=1+1'},
        {'code':'600519','name':'贵州茅台','price':1400.5,'cost':0,'rate':-0.01,'date':'2026-10-28','note':'合成记录'},
    ]}, "unquoted":"PRIVATE-SUPPLIER-RESPONSE"}


def sample(call):
    data = call.ctx.data_plane_gateway.fetch(DataRequest('market_scan',
        principal=call.ctx.data_plane_principal,connection_ids=("akshare",),actions=("query","batch")))
    return ToolResult(tool_id=call.tool_id,status="ok",source="明确合成成果验收数据",
                      warnings=["用于受控文件验收，不代表真实行情或财务"],data={"records":data.records})


def install(service,stack,*,plugin=False):
    registry = service.data_plane_registry
    config = service.config
    assert config["host"]=="127.0.0.1" and config["provider"]==("huohuo-host" if plugin else "huohuo-test")
    stack.enter_context(patch.dict(HANDLERS,{"market_overview_lookup":sample}))
    stack.enter_context(patch("huohuo.market.scan.fetch_scan",side_effect=scan))
    if registry.connections.get(config["principal"],"akshare").revision == 1:
        grant(registry,"akshare",config["principal"],rights=("batch","retain","raw_export","model","session","report","evidence","derived"))
