"""CNINFO's native page counts are needed to distinguish no items from a truncated response."""
from datetime import date, datetime
import re
from urllib.parse import urlencode

import requests

from .disclosures import SHANGHAI

_ROOT = 'https://www.cninfo.com.cn/new/'
_SIZE = 30


def _page_records(session, code, org, start, end, keyword, column='szse'):
    params = {'pageSize':str(_SIZE), 'column':column, 'tabName':'fulltext', 'plate':'',
              'stock':f'{code},{org}', 'searchkey':keyword, 'secid':'', 'category':'',
              'trade':'', 'seDate':f'{start}~{end}', 'sortName':'', 'sortType':'', 'isHLtitle':'false'}
    records = []
    identities = set()
    total = None
    for page in range(1, 101):
        response = session.post(_ROOT+'hisAnnouncement/query', data={**params,'pageNum':str(page)},
                                timeout=(3, 8), allow_redirects=False)
        response.raise_for_status()
        data = response.json()
        count = data.get('totalAnnouncement')
        if type(count) is not int or not 0 <= count <= _SIZE * 100 or (total is not None and count != total):
            raise ValueError('巨潮公告总量异常或分页期间发生变化。')
        total = count
        pages = (count + _SIZE - 1) // _SIZE
        # CNINFO can report totalpages=1 for 35 rows at pageSize=30.
        # Reconcile the actual row counts and continuation flag instead.
        if data.get('totalRecordNum') is not None and data['totalRecordNum'] != count:
            raise ValueError('巨潮公告的两个记录总数不一致。')
        if data.get('hasMore') is not None and data['hasMore'] is not (page < pages):
            raise ValueError('巨潮公告分页标志和总量不一致。')
        rows = data.get('announcements')
        if not count and 'announcements' in data and rows is None:
            rows = []
        if not isinstance(rows,list) or len(rows) != min(_SIZE, count - len(records)):
            raise ValueError('公告分页未取全，请缩小查询区间后重试。')
        for row in rows:
            if not isinstance(row,dict) or not row.get('announcementId') or not row.get('orgId'):
                raise ValueError('巨潮公告缺少披露标识。')
            key = (str(row['orgId']), str(row['announcementId']))
            if key in identities:
                raise ValueError('巨潮分页出现重复的披露标识，无法确认是否漏页。')
            identities.add(key)
            value = row.get('announcementTime')
            if type(value) not in (float,int):
                raise ValueError('巨潮公告缺少时间。')
            stamp = datetime.fromtimestamp(value/1000, SHANGHAI).strftime('%Y-%m-%d %H:%M:%S')
            if row.get('secCode') != code or str(row['orgId']) != str(org):
                raise ValueError('巨潮公告主体与证券目录不符。')
            identity = {'stockCode':row['secCode'], 'announcementId':row['announcementId'],
                        'orgId':row['orgId'], 'announcementTime':stamp}
            records.append({'代码':row['secCode'], '简称':row.get('secName'), '公告标题':row.get('announcementTitle'),
                            '公告时间':stamp, 'announcementId':str(row['announcementId']),
                            '公告链接':_ROOT+'disclosure/detail?'+urlencode(identity)})
        if len(records) == total:
            return records
    raise ValueError('公告分页超过一次查询上限，请缩小查询区间。')


def fetch_disclosures(*, symbol, market, start_date, end_date, keyword=''):
    column = 'hke' if market == '港股' else 'szse'
    if market not in ('港股','沪深京') or not re.fullmatch(r'[08][0-9]{4}' if column == 'hke' else r'[0-9]{6}', symbol):
        raise ValueError('巨潮查询市场或代码错误。')
    start, end = date.fromisoformat(start_date), date.fromisoformat(end_date)
    if start > end:
        raise ValueError('巨潮公告区间无效。')
    with requests.Session() as session:
        # Match the configured network route of the existing public adapter.
        # No account or API token is required by these two fixed endpoints.
        session.auth = lambda request: request
        session.headers.update({'User-Agent':'Mozilla/5.0', 'Referer':_ROOT+'index'})
        response = session.get(_ROOT+f'data/{column}_stock.json', timeout=(3,8), allow_redirects=False)
        response.raise_for_status()
        issuers = {r['orgId'] for r in response.json()['stockList'] if r.get('code') == symbol and r.get('orgId')}
        if len(issuers) != 1:
            raise ValueError('巨潮证券对应的披露主体不唯一或未收录。')
        return _page_records(session,symbol,issuers.pop(),start,end,keyword,column)
