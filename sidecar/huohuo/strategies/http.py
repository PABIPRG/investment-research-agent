"""与页面/DSH 共用的实例认证接口；不接受浏览器身份或任意路径。"""
from ..contracts import Invalid
from .validation import exact

def handle(handler,parts):
    api=handler.server.strategies;principal=handler.server.config['principal']
    if handler.command=='GET' and parts==['strategies']:
        return handler.reply(200,api.read(principal))
    if handler.command!='POST':raise Invalid('不支持的策略请求')
    body=handler.body()
    if parts==['strategies','query']:
        exact(body,(),('strategy_id','request_key','sector_index_code','sector_as_of','universe_name','universe_as_of'))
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
        return handler.reply(200,api.read(principal,body.get('strategy_id'),body.get('request_key'),sector,universe))
    if parts==['strategies','cancel']:
        return handler.reply(200,api.cancel(principal,body))
    if parts in (['strategies','prepare'],['strategies','commit']):
        if not isinstance(body,dict) or 'session_id' not in body:raise Invalid('缺少会话绑定')
        session=body.pop('session_id')
        method=api.prepare if parts[-1]=='prepare' else api.commit
        return handler.reply(200,method(principal,session,body))
    raise Invalid('未知策略操作')
