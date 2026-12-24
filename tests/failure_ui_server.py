"""专用合成 UAT：真实 API/SQLite，无常驻 worker、外发或真实数据源。"""
import json
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

from huohuo import server as api
from huohuo.research import snapshot

config = json.loads(Path(sys.argv[1]).read_text())
root = Path(sys.argv[1]).parent
scope = {'entity_id': 'SEC:CN:A:600519', 'exchange': 'SSE', 'operation': 'quote_snapshot'}
ids = {}


def reject_provider(*args, **kwargs):
    raise AssertionError('失败 UAT 不允许调用真实 provider')


api.collect = reject_provider
api.search_securities = reject_provider
original_get, original_post = api.Handler.do_GET, api.Handler.do_POST


def controlled_get(self):
    mode = json.loads((root / 'failure-mode.json').read_text()).get('mode') if (root / 'failure-mode.json').exists() else ''
    if self.path.startswith('/mandates') and mode in {'error', 'denied'}:
        self.authorized('user')
        return self.reply(503 if mode == 'error' else 403, {'detail': '合成读取失败，请稍后重试'})
    return original_get(self)


def failed(service):
    job = service.repo.claim('synthetic-failure')
    assert job
    service.repo.finish(job['attempt_id'], job['lease_token'], {
        'status': 'failed', 'failure_code': 'source_unavailable', 'error': '【合成验收】资料源暂时不可用；没有研究结论'})
    service.mandates.tick()
    return job


def controlled_post(self):
    if self.path in {'/fixture/new-failure', '/fixture/complete'}:
        self.authorized('user'); self.body()
        core, p = self.server.mandates, config['principal']
        if self.path == '/fixture/new-failure':
            m = core.get(p, ids['baseline'])
            core.command(p, ids['baseline'], 'retry_baseline', {
                'request_key': 'synthetic-live-failure-' + str(m['generation']),
                'expected_revision': m['mandate']['current_revision'], 'expected_generation': m['generation']})
            core.tick(); job = failed(self.server)
        else:
            core.tick(); job = self.server.repo.claim('synthetic-completion'); assert job
            doc = snapshot(scope, lambda _: ({'data': {'diff': [{'f12': '600519', 'f14': '贵州茅台', 'f2': 12.1, 'f18': 10, 'f124': int(core.repo.clock())}]}}, 'https://example.invalid/synthetic-failure-quote'))
            doc['limitations'].append('明确合成资料，仅验证失败恢复流程。')
            ev = self.server.repo.save_evidence(job['attempt_id'], job['lease_token'], doc)
            self.server.repo.finish(job['attempt_id'], job['lease_token'], {
                'status': 'succeeded', 'execution_id': job['execution_id'], 'scope': scope,
                'summary': '【合成验收】按当前资料补做成功，原失败记录保留。', 'evidence_ids': [ev['evidence_id']]})
            core.tick()
        return self.reply(200, {'ok': True, 'execution_id': job['execution_id'], 'synthetic': True})
    return original_post(self)


api.Handler.do_GET, api.Handler.do_POST = controlled_get, controlled_post


def seed(service):
    core, p = service.mandates, config['principal']
    core.sources.quote_window = lambda now: 'open'  # 失败与重试场景使用确定的开市条件。
    core.entities.directory = lambda: {'status': 'ok', 'rows': [{'code': '600519', 'name': '贵州茅台'}], 'source': {'provider': '合成目录'}}
    if (root / 'failure-seed.json').exists():
        saved = json.loads((root / 'failure-seed.json').read_text())
        assert saved['synthetic'] and not saved['external']
        ids.update(saved['mandates'])
        return
    core.notifications.save(p, {'expected_revision': 0, 'enabled': True, 'channels': ['app'], 'timezone': 'Asia/Shanghai', 'quiet_hours': None})
    def create(key, rule=None):
        r = core.entities.resolve(p, 'failure-uat', '600519股票')
        c = core.entities.confirm(p, 'failure-uat', r['snapshot_id'], r['version'], {r['mentions'][0]['mention_id']: scope['entity_id']}, 'synthetic')
        return core.create(p, {'session_id': 'failure-uat', 'confirmation_id': c['confirmations'][0]['confirmation_id'],
            'request_key': key, 'goal': '【合成验收】' + ('每日资料交付' if rule else '首次研究基准'),
            'scope': scope, 'contact_note': '仅合成应用内提醒，无真实研究或外发', **({'contact_rule': rule} if rule else {})})
    m = create('failure-baseline'); ids['baseline'] = m['mandate']['mandate_id']
    core.tick(); failed(service)
    m = create('failure-scheduled', {'mode': 'scheduled_delivery', 'time': '23:59', 'trading_days_only': False})
    ids['scheduled'] = m['mandate']['mandate_id']
    db = core.store._connect()
    db.execute('UPDATE mandate_schedules SET next_due_at=? WHERE mandate_id=?',
        ((datetime.now(timezone.utc) - timedelta(seconds=2)).isoformat(), ids['scheduled']))
    core.tick(); failed(service)
    (root / 'failure-seed.json').write_text(json.dumps({'mandates': ids, 'synthetic': True, 'external': False}))


with api.Service(config, researcher=reject_provider) as service:
    seed(service)
    def lifetime():
        sys.stdin.buffer.read(); service.shutdown()
    threading.Thread(target=lifetime, daemon=True).start()
    print('ready', flush=True)
    service.serve_forever(poll_interval=.1)
