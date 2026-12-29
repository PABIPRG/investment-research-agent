"""与页面/DSH 共用的实例认证接口；不接受浏览器身份或任意路径。"""
import base64
import binascii
from contextlib import nullcontext

from ..contracts import Invalid
from .validation import exact
from .plugins import PluginConflictError, StrategyPluginError

# 与安装管线限额对齐：编码后 base64 文本不超过 3,000,000 字符。
MAX_PLUGIN_ZIP_BASE64_CHARS = 3_000_000


def _plugin_zip_body(handler):
    """解析 zip_base64 上传体；principal 只来自实例配置，绝不接受请求体传入。"""
    body = handler.body(max_size=3_200_000)
    exact(body, ('zip_base64',), ('trust_level',))
    encoded = body['zip_base64']
    if not isinstance(encoded, str) or len(encoded) > MAX_PLUGIN_ZIP_BASE64_CHARS:
        raise Invalid('包内容超出 3,000,000 字符上限')
    try:
        zip_bytes = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise Invalid('zip_base64 不是合法的 Base64') from None
    return zip_bytes, body.get('trust_level', 'local_manual')


def _handle_plugins(handler, api, principal, parts):
    action = parts[2] if len(parts) > 2 else ''
    if len(parts) != 3:
        raise Invalid('未知策略操作')
    if action == 'preview-install':
        zip_bytes, trust = _plugin_zip_body(handler)
        return handler.reply(200, api.plugins.preview_install_zip(principal, zip_bytes, trust))
    if action == 'install':
        zip_bytes, trust = _plugin_zip_body(handler)
        return handler.reply(200, api.plugins.commit_install_zip(principal, zip_bytes, trust))
    if action == 'status':
        body = handler.body()
        exact(body, ('package_id', 'version', 'status'))
        return handler.reply(200, api.plugins.set_status(principal, body['package_id'], body['version'], body['status']))
    if action == 'uninstall':
        body = handler.body()
        exact(body, ('package_id', 'version'))
        return handler.reply(200, api.plugins.uninstall(principal, body['package_id'], body['version']))
    if action == 'export':
        body = handler.body()
        exact(body, ('package_id',), ('version',))
        view = api.plugins.get_plugin(principal, body['package_id'], body.get('version'))
        if view is None:
            raise StrategyPluginError(f'策略包不存在：{body["package_id"]}' + (f'@{body["version"]}' if body.get('version') else ''))
        zip_bytes = api.plugins.export_plugin_zip(principal, body['package_id'], view['version'])
        return handler.reply(200, {'package_id': view['package_id'], 'version': view['version'],
                                   'zip_base64': base64.b64encode(zip_bytes).decode('ascii')})
    raise Invalid('未知策略操作')


def _selectors(body):
    sector = universe = None
    if 'sector_index_code' in body or 'sector_as_of' in body:
        if 'sector_index_code' not in body or 'sector_as_of' not in body:
            raise Invalid('历史成分查询须同时提供指数代码和日期')
        sector = {'index_code':body['sector_index_code'],'as_of':body['sector_as_of']}
    if 'universe_name' in body or 'universe_as_of' in body:
        if 'universe_name' not in body:
            raise Invalid('查询板块时须提供板块名称')
        if sector is not None:
            raise Invalid('历史成分查询不能同时使用两套参数')
        universe = {'name':body['universe_name']}
        if 'universe_as_of' in body:
            universe['as_of'] = body['universe_as_of']
    return sector, universe


def _strategy_view(handler, result):
    """Only the list and chat clients opt into summaries. Keep stored receipts and digests intact."""
    if handler.headers.get("X-Huohuo-Strategy-View") != "summary":
        return result

    def comparisons(group):
        # Fixed baskets keep four copies of the replay (strategy/benchmark, gross/net).
        view = dict(group)
        for key in ("gross", "net"):
            if key in group:
                view[key] = {part: {k: v for k, v in path.items() if k in ("summary", "fees")}
                             for part, path in group[key].items()}
        return view

    def summary(item):
        report = item.get("backtest") or {}
        extended = report.get("extended_backtest") or {}
        if extended.get("engine_version") not in ("composable-v1", "strategy-date-aligned-v2"):
            return item
        compact = {k: v for k, v in report.items() if k != "completed_trades"}
        compact["extended_backtest"] = {k: v for k, v in extended.items() if k != "equity_curve"}
        if report.get("buy_and_hold"):
            compact = comparisons(compact)
            compact["buy_and_hold"] = comparisons(report["buy_and_hold"])
        return {**item, "backtest": compact}

    def run(row):
        return {**row, "result": summary(row["result"])} if row.get("result") else row

    view = dict(summary(result))
    if result.get("strategy"):
        view["strategy"] = summary(result["strategy"])
    if result.get("run"):
        view["run"] = run(result["run"])
    if "strategies" in result:
        view["strategies"] = [summary(item) for item in result["strategies"]]
    if "runs" in result:
        view["runs"] = [run(row) for row in result["runs"]]
    return view


def handle(handler, parts):
    api = handler.server.strategies; principal = handler.server.config['principal']
    if handler.command == 'GET' and parts == ['strategies']:
        return handler.reply(200, _strategy_view(handler, api.read(principal)))
    if handler.command == 'GET' and parts == ['strategies', 'plugins']:
        return handler.reply(200, {'plugins': api.plugins.list_plugins(principal)})
    if handler.command != 'POST':
        raise Invalid('不支持的策略请求')
    if parts[:2] == ['strategies', 'plugins']:
        try:
            return _handle_plugins(handler, api, principal, parts)
        except PluginConflictError as exc:
            return handler.reply(409, {'detail': exc.message, 'code': exc.code})
        except StrategyPluginError as exc:
            return handler.reply(400, {'detail': exc.message, 'code': exc.code})
    body = handler.body()
    if parts == ['strategies', 'query']:
        from .sources import project
        session = body.pop("chat_session_id", None) if isinstance(body, dict) else None
        membership, sources = {}, []
        evolution = isinstance(body,dict) and 'evolution_page' in body
        if not evolution:
            exact(body, (), ('strategy_id','request_key','sector_index_code','sector_as_of',
                             'universe_name','universe_as_of'))
            sector, universe = _selectors(body)
            if sector or universe:
                from ..research_entities.toolbox.context import ToolUnavailable
                from .sources import membership_actions
                gateway = getattr(api.store,"source_gateway",None)
                actions = membership_actions(session is not None)
                try:
                    with gateway.execution(actions=actions,budget=45) if gateway else nullcontext() as run:
                        membership = api.read_membership(sector,universe)
                        if run:
                            sources=list(run.sources)
                            if not sources:raise Invalid("板块成分缺少可核实的来源")
                except ToolUnavailable as exc:
                    raise Invalid(str(exc)) from None
        # Network reads finish before the transaction. Bind the same records and
        # source revisions that are about to leave the local instance.
        with api.store.transaction() if session is not None or sources else nullcontext():
            if sources:
                gateway.ledger.authorize(principal,sources,actions)
            if evolution:
                from .evolution_records import read_evolution_page
                result = read_evolution_page(api, principal, body)
            else:
                result = api.read(principal, body.get('strategy_id'), body.get('request_key'))
                result.update(membership)
            result = project(api.store,principal,session,_strategy_view(handler, result),sources)
        return handler.reply(200, result)
    if parts == ['strategies', 'cancel']:
        return handler.reply(200, api.cancel(principal, body))
    if parts in (['strategies', 'prepare'], ['strategies', 'commit']):
        if not isinstance(body, dict) or 'session_id' not in body: raise Invalid('缺少会话绑定')
        session = body.pop('session_id')
        chat = body.pop('chat_session_id', None)
        if chat is not None and chat != session:
            raise Invalid("会话不匹配")
        if parts[-1] == 'prepare':
            return handler.reply(200,api.prepare(principal,session,body,chat=chat is not None))
        result = api.commit(principal, session, body)
        from .sources import project
        return handler.reply(200, project(api.store,principal,chat,_strategy_view(handler, result)))
    raise Invalid('未知策略操作')
