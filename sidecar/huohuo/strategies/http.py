"""与页面/DSH 共用的实例认证接口；不接受浏览器身份或任意路径。"""
import base64
import binascii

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


def handle(handler, parts):
    api = handler.server.strategies; principal = handler.server.config['principal']
    if handler.command == 'GET' and parts == ['strategies']:
        return handler.reply(200, api.read(principal))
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
        if isinstance(body, dict) and 'evolution_page' in body:
            from .evolution_records import read_evolution_page
            return handler.reply(200, read_evolution_page(api, principal, body))
        exact(body, (), ('strategy_id', 'request_key', 'sector_index_code', 'sector_as_of', 'universe_name', 'universe_as_of'))
        sector=None
        if 'sector_index_code' in body or 'sector_as_of' in body:
            if 'sector_index_code' not in body or 'sector_as_of' not in body:raise Invalid('历史成分查询须同时提供指数代码和日期')
            sector={'index_code':body['sector_index_code'],'as_of':body['sector_as_of']}
        universe=None
        if 'universe_name' in body or 'universe_as_of' in body:
            if 'universe_name' not in body:raise Invalid('查询板块时须提供 universe_name')
            if sector is not None:raise Invalid('历史成分查询不能同时使用两套参数')
            universe={'name':body['universe_name']}
            if 'universe_as_of' in body:universe['as_of']=body['universe_as_of']
        return handler.reply(200, api.read(principal, body.get('strategy_id'), body.get('request_key'), sector, universe))
    if parts == ['strategies', 'cancel']:
        return handler.reply(200, api.cancel(principal, body))
    if parts in (['strategies', 'prepare'], ['strategies', 'commit']):
        if not isinstance(body, dict) or 'session_id' not in body: raise Invalid('缺少会话绑定')
        session = body.pop('session_id')
        method = api.prepare if parts[-1] == 'prepare' else api.commit
        return handler.reply(200, method(principal, session, body))
    raise Invalid('未知策略操作')
