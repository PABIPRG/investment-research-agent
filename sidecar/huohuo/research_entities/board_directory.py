"""Per-instance exchange snapshots. Only public codes and names may reach disk."""
import json
import logging
import os
import re
import tempfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from ..execution import digest
from .research_scope import eligible

BOARDS = {'sh': ('SSE', '沪市主板', r'60[0135][0-9]{3}'),
          'star': ('SSE', '科创板', r'68[89][0-9]{3}'),
          'sz': ('SZSE', '深市', r'(?:00[0123]|30[01])[0-9]{3}')}
LOG = logging.getLogger(__name__)


def failure_reason(exc):
    reason = getattr(exc, 'failure_reasons', {}).get('directory')
    if isinstance(exc, TimeoutError):
        reason = 'timeout'
    return {'timeout':'名录请求超时', 'rate_limited':'名录请求被限流',
            'circuit_open':'来源连续失败，已暂停请求'}.get(reason, '名录暂不可用或校验未通过')


def targets(keyword, explicit):
    for key, (market, _, pattern) in BOARDS.items():
        if eligible(market) and (not explicit or explicit == market):
            if not re.fullmatch(r'[0-9]{6}', keyword) or re.fullmatch(pattern, keyword):
                yield key


def _path(access, board):
    route = access.inputs['mainland'][1]
    key = digest([access.principal, route.account.epoch, route.account.revision,
                  route.account.scope_revision, route.upstream_revision, board])
    return Path(access.gateway.directory_root) / (key + '.json')


def _clean(board, rows):
    result = {}
    for row in rows:
        code, name = row['code'], row['name']
        if not re.fullmatch(BOARDS[board][2], code):
            continue
        if not isinstance(name, str) or not name.strip() or len(name) > 100 or code in result:
            raise ValueError('invalid board listing')
        result[code] = name.strip()
    if not result:
        raise ValueError('empty board')
    return [{'code':code,'name':name} for code,name in result.items()]


def _restore(path, board, part, now):
    if not path.is_file():
        return
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if not 0 < data['loaded'] <= now or data['board'] != board:
            return
        from .security_search import _search
        _search('全部', lambda: _clean(board, data['rows']), now=data['loaded'], cache=part)
    except (ValueError, TypeError, OSError, KeyError):
        LOG.warning('directory_cache_invalid board=%s', board)


def _publish(path, board, rows, now):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, mode='w', encoding='utf-8', delete=False)
    try:
        with tmp:
            json.dump(dict(board=board, loaded=now, rows=rows),tmp,ensure_ascii=False)
        os.replace(tmp.name,path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def lookup(access, cache, board, keyword, now, *, scheduled=False):
    from .security_search import _Directory, _search, _stamp, _rows
    extra = ('scheduled','batch') if scheduled else ()
    retain = access.permitted('mainland', *extra, 'retain')
    if scheduled and not retain:
        return [], {}
    path = _path(access, board) if retain else None
    with cache.lock:
        if board not in cache.boards:
            part = _Directory()
            if path:
                _restore(path, board, part, now)
            cache.boards[board] = part
        part = cache.boards[board]

    def fetch():
        rights = (*extra, 'retain') if retain else extra
        rows = _clean(board, access.load('mainland',board=board,extra=rights))
        if part.catalog and len(rows) < len(part.catalog) * .9:
            raise ValueError('incomplete board')
        if path:
            access.check()
            try:
                _publish(path, board, rows, now)
            except OSError:
                LOG.warning('directory_cache_write_failed board=%s', board)
        return rows

    result = _search(keyword, fetch, now=now, cache=part)
    source = {**result['source'], 'provider':BOARDS[board][1]+'股票名录', 'status':result['status']}
    loaded = datetime.fromisoformat(source['fetched_at']).timestamp() if source['fetched_at'] else 0
    return _stamp(_rows(result['candidates']), source, loaded, now), source


def refresh(gateway, principal, now):
    from ..data_plane.providers.directory import DirectoryAccess
    from .security_search import _directory
    access = DirectoryAccess(gateway, principal)
    if not access.permitted('mainland', 'scheduled', 'batch', 'retain'):
        return False
    cache = _directory(access)
    complete = True
    for board in BOARDS:
        _, source = lookup(access, cache, board, '全部', now, scheduled=True)
        if source.get('status') not in ('ok','empty'):
            complete = False
    return complete


def maintain(gateway, principal, stop):
    """Check authorization again each day and after a failed or disabled run."""
    import time
    day = None
    while not stop.is_set():
        try:
            today = datetime.now(ZoneInfo('Asia/Shanghai')).date()
            if day != today and refresh(gateway, principal, time.time()):
                day = today
        except Exception as exc:
            LOG.warning('directory_refresh_failed kind=%s',type(exc).__name__)
        finally:
            gateway.registry.store.close_current_connection()
        stop.wait(600)


def held_listing(access, cache, keyword, explicit, now):
    """A verified local binding may identify a public code, never grant a chat receipt."""
    from .security_search import _stamp, TTL, CATALOG_RETRY
    from .security_identity import binding_version
    read = getattr(access.gateway, 'directory_holdings', None)
    if not read or not access.allows('mainland'):
        return []
    matches = [(code, binding) for code, binding in read(access.principal, keyword)
               if binding.get('entity_id') == 'SEC:CN:A:' + code
               and binding.get('identity_version') == binding_version(binding)
               and binding['identifiers'].get('security_code') == code
               and binding['attributes'].get('identity_status') == 'verified'
               and binding['identifiers'].get('exchange') in ('SSE','SZSE')
               and eligible(binding['identifiers']['exchange'])
               and (not explicit or explicit == binding['identifiers']['exchange'])]
    if len(matches) != 1:
        return []
    code, binding = matches[0]
    with cache.single_locks[hash(code) % len(cache.single_locks)]:
        saved = cache.single.get(code)
        if saved and saved[0] > now:
            return saved[1]
        try:
            records = access.load('mainland', symbol=code)
            if len(records) != 1 or records[0]['instrument_key'] != binding['instrument_key']:
                return []
            rows = _stamp(records, {'provider':'交易所单证券核实'}, now, now)
            cache.single[code] = now + TTL, rows
            return rows
        except Exception as exc:
            LOG.warning('holding_listing_unavailable kind=%s',type(exc).__name__)
            cache.single[code] = now + CATALOG_RETRY, []
            return []


def alternate(access, cache, code, now):
    """CNINFO's issuer adapter downloads a fixed public file and matches locally."""
    from ..data_plane.contracts import ProviderUnavailableError
    from .security_search import _rows, _stamp, TTL, CATALOG_RETRY
    if not access.backup or not re.fullmatch('[0-9]{6}', code):
        return []
    key = ('cninfo', code)
    with cache.single_locks[hash(code) % len(cache.single_locks)]:
        saved = cache.single.get(key)
        if saved and saved[0] > now:
            return saved[1]
        try:
            records = access.backup_listing(code)
        except ProviderUnavailableError:
            cache.single[key] = now + CATALOG_RETRY, []
            return []
        rows = _stamp(_rows([r for r in records if r.get('code') == code]),
                      {'provider':'巨潮资讯 A 股披露主体名录'}, now, now)
        with cache.identity_lock:
            if len(cache.single) >= 256:
                cache.single.pop(next(iter(cache.single)), None)
            cache.single[key] = now + TTL, rows
        return rows
