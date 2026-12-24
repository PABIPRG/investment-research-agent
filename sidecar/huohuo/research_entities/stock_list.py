"""Extract bounded, verbatim security fragments before looking up their identities."""
import re

from .extractor import mentioned_codes, mentions_collection, private_fragment
from .normalizer import security_code_token


LIST_SEPARATOR = re.compile(r'[、,，\n]+')
_LIST_ITEM = re.compile(r'(?:[a-z]{0,4}[\u4e00-\u9fff]{2,10}(?:-?[ABUWDRＡＢ]{1,3})?|[a-z][a-z0-9 .&-]{1,32})', re.I)
_WITH_CODE = re.compile(r'(.+?)(?:\s*[（(]\s*([a-z0-9.]+)\s*[）)]|\s+([a-z0-9.]+))',re.I)
_VENUE = r'(?:[AaHh]\s*股|港股|港交所|境内|内地|香港|沪深京?|北交所|上交所|深交所|[沪深京]市|沪股|深股)(?:市场)?'
_VENUES = _VENUE + r'(?:\s*(?:和|与|、|及)\s*' + _VENUE + r')*'
_DIRECTIVE = (r'(?:(?:只|仅|限于|排除|忽略|不要|不|别|不用|无需)(?:看|查|限|包含|含|考虑|研究|分析)?\s*'
              + _VENUES + r'|除了?' + _VENUES + r'(?:以|之)?外|' + _VENUES +
              r'\s*(?:都|也)?(?:除外|以外|之外|除去|排除在外|(?:先|暂时?)?(?:不看|不查|不考虑|不纳入|不包括|不联读|'
              r'(?:不要|不用|不必|无需|别)(?:看|查|联读|考虑|纳入|查询)?)))')
_LEADING_SCOPE = re.compile(r'^(?:' + _DIRECTIVE + r'\s*[,，:：]\s*)+')
_TRAILING_SCOPE = re.compile(r'(?:[,，]\s*' + _DIRECTIVE + r'\s*)+$')
_PRIVATE_TAIL = re.compile(
    r'[,，、；;。\n]\s*(?:我(?:的)?)?(?:备注|附言|隐私|私人|卡号|银行卡|资金|备用金|(?:持仓)?市值|'
    r'账户|账号|密码|手机|电话|验证码|余额|成本(?!多少)|金额|数量|仓位|(?:note|memo|account|balance)\b)',re.I)
_LIST_PREFIX = re.compile(
    r'^(?:(?:请|麻烦)?(?:帮我|给我|我想)?(?:分析|研究|核对|对比|比较|看看|看下|看一看|看一下|回看|查询|查查|查)(?:一下|下)?\s*)?'
    r'(?:(?:我的持仓|我的自选|我的仓位|我持仓|当前持仓)(?:里[的面]?|中的?|的|是|有)?\s*)?'
    r'(?:(?:这[几一二两三四五六七八九十\d]+只|以下|这些)?(?:股票(?:清单|名单)?|个股|A股|港股|北交所(?:股票)?)\s*)?[:：,，]?\s*')
_COUNT_SUFFIX = re.compile(r'[\s,，]*这[几一二三四五六七八九十两\d]+只(?:股票|个股|A股|港股)?$')
_METRIC = r'(?:行情|股价|股息|走势|表现|风险|估值|基本面|财报|(?:历史|更正|最新)?公告|年报|季报|业绩)'
# The resolver can also be called directly, without the host's automatic list pre-step.
_SAVED_MATERIAL = re.compile(
    r'历史(?:回放|回看|复核)|(?:已(?:经)?(?:保存|存档|留存)|(?:保存|存档|留存|存)过?的|(?:之前|上次|上回|原来|当时|先前)的)'
    r'.{0,8}(?:公告|研究|报告|研报|原文|依据|行情|结果)|(?:回看|回放|重看|调出|找回)[^、，,\n]{0,12}(?:公告|研报|研究|报告|原文|依据)|'
    r'(?:更正|修订).{0,35}(?:用过|用到|采用|影响.{0,8}(?:报告|研究|委托|回测|筛选|成果)|(?:报告|研究|委托|回测|筛选|成果).{0,8}影响)')
_LIST_SUFFIX = re.compile(
    r'[，,\s]*(?:这几只(?:股票)?)?的?(?:(?:最近|近|过去)(?:\s*[一二三四五六七八九十两\d]{1,3}\s*个?\s*(?:交易日|天|日|周|月|季度|年))?|近期|今天|这几天)?的?\s*'
    rf'(?:有(?:什么|哪些|没有)(?:新)?(?:变化|消息|进展|公告)|{_METRIC}(?:[和与及]{_METRIC})*(?:怎么样|如何|对比|比较)?|怎么样|如何)$')
# Separate instructions from the names before splitting conjunctions. A tail
# such as “最新财报的营收和利润” must never produce two public search requests.
_RESEARCH_CLAUSE = re.compile(
    r'^(?:请(?:再|分别|帮我)?(?:看|说|分析|比较|列|给)|分别|重点|主要看|最新|最近|近期|过去|今天(?=.{3})|'
    r'(?:和|与|较|对比)?(?:去年|今年|上季度|上半年|下半年|[12]\d{3}\s*年))|(?:吗|呢|如何|哪些|怎么样)$')
_PORTFOLIO_METRICS = {'风险', '收益', '收益率', '盈亏', '估值', '走势', '行情', '基本面', '仓位',
                      '行业分布', '行业占比', '集中度', '持仓占比', '市值', '涨跌幅', '回撤'}
_ACCOUNT_OR_CLAUSE = re.compile(
    r'持仓|持有|自选|仓位|成本|盈亏|金额|数量|股数|股价|价格|余额|买入|卖出|买了|卖了|备注|附言|账户|账号|市值|卡号|银行卡|备用金|'
    r'密码|验证[码号]|电话|邮箱|住址|私人|隐私|保密|不要|要不要|能否|是否|我的|帮我|帮忙|请问|分析|核对|看看|查查|股票|财报|怎么|多少|'
    r'能不能|会不会|值不值|该不该|[吗呢吧呀啊]$|^.{2,}的|'
    r'^(?:我(?:想|们|在|有|买|卖|觉得|认为|打算|给|要)|[这那](?:个|里|些)?是|别(?:让|告诉|说|把)|请|查|看一下)|'
    r'\b(?:my|cost|price|shares|account|password|note|please|should)\b', re.I)


def split_query(query):
    """Return a safe prefix and, at most, one possible name for *local* matching."""
    tail = _PRIVATE_TAIL.search(query)
    if tail and query[:tail.start()].strip():
        query = query[:tail.start()]
    # A comma can separate both the names and a follow-up about saved work.
    # Split the latter only after an explicit list and a completed metric.
    metric = re.search(_METRIC + r'(?=[,，；;。])',query)
    if (metric and LIST_SEPARATOR.search(query,0,metric.start())
            and _SAVED_MATERIAL.search(query,metric.end()+1)):
        return query[:metric.end()], None
    # A comma following a completed enumeration starts a new clause. A
    # short comment there can look exactly like a name, even to the model.
    if '、' in query:
        end = re.search(r'[,，；;。]', query[query.rindex('、')+1:])
        if end:
            before = query.rindex('、') + 1 + end.start()
            after = query[before+1:].strip().rstrip('。！？!?')
            pair = _WITH_CODE.fullmatch(after)
            if (not _LIST_SUFFIX.fullmatch(after) and not _RESEARCH_CLAUSE.search(after)
                    and not re.search(r'成本|盈亏|数量|金额|股数|多少',after)
                    and not security_code_token(after) and not (pair and security_code_token(pair[2] or pair[3]))):
                name = _LIST_SUFFIX.sub('',after).strip()
                return query[:before], name if _LIST_ITEM.fullmatch(name) and directory_keyword(name) else None
    return query, None


def security_query(query, rows=()):
    """Keep offsets in the original sentence and restore only verified exact names."""
    prefix, last = split_query(query)
    if last and any(last.casefold()==label.casefold() for row in rows if row.get('usable_for_confirmation',True)
                    for label in (row['name'],*row.get('aliases',()))):
        return query[:query.index(last,len(prefix))+len(last)]
    return prefix


def _list_body(query):
    value = _LEADING_SCOPE.sub('', query.strip().rstrip('。！？!?'))
    value = _LIST_PREFIX.sub('', _TRAILING_SCOPE.sub('', value), count=1)
    return _COUNT_SUFFIX.sub('', _LIST_SUFFIX.sub('', value)).strip()


def directory_keyword(value):
    """The public suggestion endpoint accepts only a short security name/code, never a sentence."""
    if security_code_token(value):
        return True
    if (value in _PORTFOLIO_METRICS or re.fullmatch(_METRIC, value) or re.fullmatch(_VENUES, value)
            or _ACCOUNT_OR_CLAUSE.search(value) or _SAVED_MATERIAL.search(value)
            or _RESEARCH_CLAUSE.search(value) or mentions_collection(value)):
        return False
    return bool(_LIST_ITEM.fullmatch(value) or re.fullmatch(
        r'\*?st[\u4e00-\u9fff]{1,8}|[\u4e00-\u9fff]{1,8}(?:[0-9]{1,4}|[0-9]{0,4}etf)|[0-9]{1,4}etf', value, re.I))


def directory_fragments(query, mentions=None):
    # A supplied substring is not permission to send account details. Check codes
    # against their boundaries in the original query, including omitted hints.
    query = security_query(query)
    if _SAVED_MATERIAL.search(query):
        return []
    codes = list(mentioned_codes(query))
    names = stock_list_mentions(query) or [m for m in mentions or () if m in query]
    if not names or list(names) == [query]:
        value = _list_body(query)
        # A separate account clause does not invalidate the name before it.
        # Never derive additional names by splitting the account text itself.
        parts = LIST_SEPARATOR.split(value, maxsplit=1)
        if len(parts) == 1 or re.match(r'\s*(?:我的)?(?:成本|金额|数量|仓位|备注)', parts[1]):
            names = [parts[0].strip()]
        else:
            names = []
    keys = [s for s in names if s in query and not security_code_token(s) and directory_keyword(s)
            and not private_fragment(query,query.index(s))]
    keys = list(dict.fromkeys([*keys, *codes]))
    return keys if len(keys) <= 12 else []


def stock_list_mentions(query, rows=()):
    """只补齐简单的逐项名单。数量、价格、长句等复杂输入留给显式提及。"""
    query = security_query(query, rows)
    if _SAVED_MATERIAL.search(query):
        return []
    value = _list_body(query)
    if not LIST_SEPARATOR.search(query):
        # Two unambiguous codes joined by 和/与 need individual directory
        # lookups too. Do not turn free text or a company name into a list.
        pair = re.split(r'\s*(?:和|与|以及)\s*', value)
        if len(pair) == 2 and all(security_code_token(item) for item in pair):
            return pair
        return []
    if re.search(r'\d\s*(?:股(?!票)|元|手|%|万|亿)',value):
        return []
    if re.search(r'成本|盈亏|股数|仓位|数量|金额|多少|怎么|帮我|我的|不要|添加|删除|买入|卖出', value):
        return []
    exact = {label.casefold() for row in rows for label in [row['name'], *row.get('aliases', ())]}
    names = []
    for item in LIST_SEPARATOR.split(value):
        token = item.strip()
        if names and token.casefold() not in exact and _RESEARCH_CLAUSE.search(token):
            names.extend(mentioned_codes(token))
            continue
        # Prefer a full directory name to a conjunction inside the name.
        # Separate the actual source spans of e.g. 影石创新（688775） so the
        # existing subject builder can merge equal IDs or ask about a conflict.
        linked = None if token.casefold() in exact else re.fullmatch(r'(.{2,}?)\s*(?:和|与|以及)\s*(.{2,})', token)
        parts = [s.strip() for s in linked.groups()] if linked else [token]
        if linked:
            # Adjacent full names such as 长和 + 和而泰 leave no spare separator.
            for i in range(2,len(token)-1):
                if token[:i].casefold() in exact and token[i:].casefold() in exact:
                    parts = [token[:i],token[i:]]
                    break
        for part in parts:
            pair = _WITH_CODE.fullmatch(part)
            if pair and security_code_token(pair[2] or pair[3]):
                names.extend((pair[1].strip(),pair[2] or pair[3]))
            elif _LIST_ITEM.fullmatch(part) or security_code_token(part):
                names.append(part)
            else:
                # Never send the entire sentence to a public directory.
                # An explicit code in a longer clause is still unambiguous.
                names.extend(mentioned_codes(part))
    # One name followed by a comma and a question is still a lookup.
    # A comma can separate two instructions. Only use verified local names,
    # codes or plausible individual names for a list, never an entire clause.
    if not 1 <= len(names) <= 12 or any(name.casefold() not in exact and not directory_keyword(name)
                                      for name in names):
        return []
    return names
