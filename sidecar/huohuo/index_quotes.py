"""盘中指数的正式实体与来源代码。编制方、行情市场、六位代码各有含义。"""
from typing import NamedTuple


class IndexQuote(NamedTuple):
    entity_id: str
    code: str
    name: str
    exchange: str
    provider: str

    @property
    def secid(self):
        return ('1.' if self.exchange == 'SSE' else '0.') + self.code

    @property
    def symbol(self):
        return ('sh' if self.exchange == 'SSE' else 'sz') + self.code

    def confirmed_by(self, item):
        ids = item.get('identifiers', {})
        return (item.get('entity_id') == self.entity_id and item.get('entity_type_code') == 'ENTITY_01_03'
                and ids.get('index_code') == self.code
                and (ids.get('provider') or ids.get('exchange')) == self.provider
                and ids.get('exchange') in (None, self.provider, self.exchange))


# 与原简报的四条实时路由共用，不从日线目录推导盘中覆盖范围。
_ROUTES = (
    IndexQuote('INDEX:SSE:000001', '000001', '上证指数', 'SSE', 'SSE'),
    IndexQuote('INDEX:SZSE:399001', '399001', '深证成指', 'SZSE', 'SZSE'),
    IndexQuote('INDEX:CHINEXT', '399006', '创业板指', 'SZSE', 'SZSE'),
    IndexQuote('INDEX:CSI300', '000300', '沪深300', 'SSE', 'CSI'),
)
BY_ENTITY = {row.entity_id: row for row in _ROUTES}
BY_CODE = {row.code: row for row in _ROUTES}
POINT_DIRECTIONS = {'<': '低于', '<=': '不高于', '>': '高于', '>=': '不低于'}


def point_text(value):
    """不改变比较精度，仅省略显示值末尾的 .0。"""
    return str(value).removesuffix('.0')


def is_index(scope):
    return isinstance(scope, dict) and str(scope.get('entity_id', '')).startswith('INDEX:')


def index_for(scope):
    if not is_index(scope):
        return None
    route = BY_ENTITY.get(scope['entity_id'])
    return route if (route and scope.get('exchange') == route.exchange
                     and scope.get('operation') == 'market_quote') else None
