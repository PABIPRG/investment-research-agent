"""出处 UI 回放：真实证据持久化，固定合成资料，零外部请求。"""
import runpy
import time
from pathlib import Path
from huohuo.research_entities.toolbox.registry import HANDLERS
from huohuo.research_entities.toolbox.contracts import ToolResult


def sample(call):
    time.sleep(1)
    data = {'records': [{'名称': '上证指数', '最新价': 3200, '日期': '2026-11-06'}]}
    if call.tool_id == 'market_news_lookup':
        data = {'records': [{'标题': '合成快讯：海外市场波动', '来源': '合成发布方', '发布时间': '2026-11-06 15:00', '内容': '仅用于出处交互验收，不代表真实市场。'}]}
    return ToolResult(tool_id=call.tool_id, status='ok', source='明确合成出处验收', data=data)


for name in ['market_overview_lookup', 'market_news_lookup', 'sector_ranking_lookup']:
    HANDLERS[name] = sample
runpy.run_path(str(Path(__file__).with_name('night_research_server.py')), run_name='__main__')
