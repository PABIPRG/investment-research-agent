"""The existing Eastmoney directory, decoded without AKShare/pandas/JavaScript.

Executed as a standalone stdlib-only script to keep the parent's hard process
deadline without importing the complete research or AKShare package.
"""
import json
import re
import sys
from urllib.request import Request, HTTPRedirectHandler, build_opener


class _RejectRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


urlopen = build_opener(_RejectRedirect()).open

URL = 'https://fund.eastmoney.com/js/fundcode_search.js'
PROVIDER = 'eastmoney.fund_directory'
NETWORK_TIMEOUT = 6
MAX_BYTES = 8 * 1024 * 1024
FIELDS = ('基金代码', '拼音缩写', '基金简称', '基金类型', '拼音全称')


def parse_catalog(body):
    if len(body) > MAX_BYTES:
        raise ValueError('fund directory exceeds size limit')
    match = re.fullmatch(r'\s*var\s+r\s*=\s*(\[.*\])\s*;\s*', body.decode('utf-8-sig'), re.S)
    if not match:
        raise ValueError('unexpected fund directory format')
    source = json.loads(match[1])
    if not isinstance(source, list) or not source:
        raise ValueError('empty fund directory')
    rows, seen = [], set()
    for row in source:
        if (not isinstance(row, list) or len(row) != len(FIELDS)
                or not isinstance(row[0], str) or not re.fullmatch(r'\d{6}', row[0])
                or not isinstance(row[2], str) or not row[2].strip()
                or any(v is not None and not isinstance(v, str) for v in row[1:])
                or row[0] in seen):
            raise ValueError('invalid or duplicate fund directory record')
        seen.add(row[0])
        rows.append(dict(zip(FIELDS, row)))
    return rows


def fetch_catalog():
    request = Request(URL, headers={'User-Agent': 'Mozilla/5.0'})
    with urlopen(request, timeout=NETWORK_TIMEOUT) as response:
        return parse_catalog(response.read(MAX_BYTES + 1))


if __name__ == '__main__':
    try:
        print(json.dumps(fetch_catalog(), ensure_ascii=False))
    except Exception as error:
        # Never publish source response bodies, URLs with query parameters or env.
        print(type(error).__name__ + ': fund directory unavailable', file=sys.stderr)
        sys.exit(1)
