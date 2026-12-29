"""出处 UI 回放：真实来源范围、证据持久化，固定合成资料，零外部请求。"""
import os
import runpy
import time
from pathlib import Path
from unittest.mock import patch

from huohuo import server as api
from huohuo.data_plane import AkShareProvider
from huohuo.research_entities.toolbox.registry import HANDLERS
from huohuo.research_entities.toolbox.contracts import ToolResult

READERS = {
    'market_overview_lookup': 'stock_zh_a_spot_em',
    'market_news_lookup': 'stock_info_global_em',
    'sector_ranking_lookup': 'stock_board_industry_summary_ths',
}


def synthetic_read(request):
    function = request['function']
    assert function in READERS.values()
    time.sleep(1)
    if function == READERS['market_news_lookup']:
        title = '合成快讯：海外市场波动'
        return {'records': [{'title': title, '标题': title, '来源': '合成发布方', '发布时间': '2026-11-06 15:00',
                             '内容': '仅用于出处交互验收，不代表真实市场。'}]}
    return {'records': [{'名称': '上证指数', '最新价': 3200, '日期': '2026-11-06', 'date': '2026-11-06'}]}


def sample(call):
    frame = call.ctx.call_akshare(READERS[call.tool_id])
    return ToolResult(tool_id=call.tool_id, status='ok', source='明确合成出处验收',
                      data={'records': frame.to_dict(orient='records')})


class EvidenceService(api.Service):
    def __init__(self, config):
        if config.get('provider') != 'huohuo-test' or config.get('host') != '127.0.0.1':
            raise ValueError('出处回放仅用于本地合成实例')
        super().__init__(config)
        if os.environ.get('HUOHUO_MOTION_UAT') == '1':
            # Keep real DSH calls in progress without any upstream requests or invented facts.
            def study(principal, session, call_id, tool_id, arguments):
                assert tool_id in ('financials_lookup', 'announcement_search', 'research_batch')
                time.sleep(3)
                return {'status': 'unavailable', 'error': '动作合成验收，无真实市场数据。'}
            self.research_tools.run = study
        # 在本次临时实例里为合成读取器设置会话用途，使用正式网关登记来源。
        registry = self.data_plane_registry
        registry.register(AkShareProvider(caller=synthetic_read))
        catalog, principal = registry.connections, config['principal']
        revision = catalog.get(principal, 'akshare').revision
        catalog.command(principal, dict(
            action='update', connection_id='akshare', request_id=f'synthetic-evidence-{revision}',
            expected_revision=revision, enabled=True,
            scope={'rights': {k: 'allow' for k in ('model', 'session', 'derived', 'evidence', 'compute')}},
        ))


with patch.dict(HANDLERS, {name: sample for name in READERS}), patch.object(api, 'Service', EvidenceService):
    runpy.run_path(str(Path(__file__).with_name('night_research_server.py')), run_name='__main__')
