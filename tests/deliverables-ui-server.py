"""隔离成果 UAT：使用真实 HTTP/证据入库，数据明确合成，无外部请求。"""
import runpy
from datetime import date, timedelta
from math import sin
from pathlib import Path
from huohuo.research_entities.toolbox.registry import HANDLERS
from huohuo.research_entities.toolbox.contracts import ToolResult


def sample(call):
    weekly = [{'date': (date(2026, 7, 3) + timedelta(days=7 * i)).isoformat(),
               'sales': sales, 'receipts': receipts, 'stores': 16 + i // 2}
              for i, (sales, receipts) in enumerate([
                  (62, 52), (65, 61), (61, 56), (72, None), (74, 63), (70, 68), (78, 66), (82, 75)])]
    return ToolResult(tool_id=call.tool_id, status='ok', source='合成经营周报',
                      warnings=['合成数据，仅供演示。'], data={
                          'weekly': weekly[::-1],
                          'method': '销售额按门店确认日期统计，回款按到账日期统计。第 4 周回款记录缺失。',
                          'records': [
                          {'code': '000001', 'name': '平安银行', 'price': 12.3, 'cost': None, 'rate': 0.08, 'date': '2026-10-29', 'note': '=1+1'},
                          {'code': '600519', 'name': '贵州茅台', 'price': 1400.5, 'cost': 0, 'rate': -0.01, 'date': '2026-10-28', 'note': '合成记录'},
                      ]})


def sample_index(call):
    assert call.entities[0].entity_id == 'INDEX:CSI300'
    assert call.params['start_date'] == '2026-07-01' and call.params['end_date'] == '2026-09-30'
    records = []
    for i in range(92):
        day = date(2026, 7, 1) + timedelta(days=i)
        if day.weekday() < 5:
            close = round(4000 + 2 * i + 58 * sin(i / 8) + 20 * sin(i / 2), 2)
            records.append({'date': day.isoformat(), 'close': None if i == 42 else close})
    return ToolResult(tool_id=call.tool_id, status='ok', source='合成日线样本',
                      warnings=['合成数据，仅用于验收，不代表真实行情。'],
                      data={'index_name': '沪深300', 'index_code': '000300', 'records': records[::-1]})


HANDLERS['market_overview_lookup'] = sample
HANDLERS['index_performance_lookup'] = sample_index
runpy.run_path(str(Path(__file__).with_name('night_research_server.py')), run_name='__main__')
