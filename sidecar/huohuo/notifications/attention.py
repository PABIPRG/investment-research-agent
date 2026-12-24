"""需要用户介入的持久事项，复用通知 outbox；不产生研究结论或模型调用。"""
import hashlib
import json
import uuid
import re
from ..contracts import Invalid, canonical
from ..execution import Missing, Conflict
from .configuration import CHANNELS
from .presentation import execution_conclusion, name_for, text


class Attention:
    def __init__(self, notifications):
        self.n = notifications
        self.core, self.store = notifications.core, notifications.store

    def upsert(self, principal, key, token, kind, title, body, **source):
        db, now = self.store._connect(), self.core.repo.clock()
        old = db.execute('SELECT * FROM notification_attention WHERE principal=? AND source_key=? ORDER BY created_at DESC,rowid DESC LIMIT 1', (principal, key)).fetchone()
        if old and (old['status'] == 'pending' or old['source_token'] == token):
            if old['status'] == 'pending':
                db.execute('UPDATE notification_attention SET title=?,body=?,execution_id=?,source_token=?,source_checked_at=?,updated_at=? WHERE id=?',
                           (title, body, source.get('execution_id'), token, now, now, old['id']))
            return old['id']
        ident = 'ATN_' + uuid.uuid4().hex
        fields = dict(id=ident, principal=principal, source_key=key, source_token=token,
                      source_kind='session' if source.get('session_id') else 'mandate', kind=kind,
                      title=text(title, 80), body=text(body, 240), status='pending',
                      source_checked_at=now, created_at=now, updated_at=now, **source)
        db.execute(f'INSERT INTO notification_attention({",".join(fields)}) VALUES({",".join("?" for _ in fields)})', tuple(fields.values()))
        return ident

    def sync_mandates(self):
        db, now = self.store._connect(), self.core.repo.clock()
        active = set()
        for m in db.execute('SELECT m.*,COALESCE(g.generation,0) AS generation FROM mandates m LEFT JOIN mandate_generation g USING(mandate_id)').fetchall():
            if m['status'] not in {'tracking', 'pending_requirements'}:
                continue
            revision = self.store.get_revision(m['mandate_id'], m['current_revision'])
            if revision.scope.get('kind') == 'strategy_validation':
                continue
            source = dict(mandate_id=m['mandate_id'], revision=m['current_revision'], generation=m['generation'])
            key = f'mandate:{m["mandate_id"]}:{m["current_revision"]}:{m["generation"]}'
            name = name_for(revision)
            if m['status'] == 'pending_requirements':
                active.add(self.upsert(m['principal_id'], key, key, 'requirements', f'{name}：还需要你补充一点信息',
                                      '研究范围还没有确认完整，补充后火火才能继续。', **source))
                continue
            e = db.execute('SELECT e.* FROM executions e JOIN execution_jobs x ON x.execution_id=e.id WHERE x.mandate_id=? AND x.revision=? AND x.generation=? ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1',
                           (m['mandate_id'], m['current_revision'], m['generation'])).fetchone()
            if e and e['status'] in {'failed', 'interrupted'}:
                from ..research_partner.failure_handling import project
                conclusion = execution_conclusion(self.store, e['id'])
                if conclusion is None or revision.scope.get('operation') != 'market_brief':
                    handling = project(self.core, m['mandate_id'])
                    if handling:
                        detail = handling['reason'] + '。' + handling['impact'] + handling['next_step']
                        if conclusion:
                            conclusion = {**conclusion, 'body': conclusion['body'] + '\n' + detail}
                        else:
                            conclusion = {'title': f'{name}的研究没能完成', 'body': detail}
                if conclusion is None:
                    conclusion = {'title': f'{name}的研究没能完成',
                                  'body': '这次研究没有完成，需要你查看原因，再决定是否重试或调整约定。'}
                active.add(self.upsert(m['principal_id'], key, e['id'], 'research_failed',
                                      conclusion['title'], conclusion['body'], execution_id=e['id'], **source))
        for row in db.execute("SELECT id FROM notification_attention WHERE source_kind='mandate' AND status='pending'").fetchall():
            if row['id'] not in active:
                db.execute("UPDATE notification_attention SET status='resolved',updated_at=? WHERE id=?", (now, row['id']))

    def sync_sessions(self, principal, items, observed):
        if (not isinstance(items, list) or len(items) > 1000 or not isinstance(observed, list)
                or len(observed) > 1000 or any(not isinstance(s, str) or not 1 <= len(s) <= 200 for s in observed)):
            raise Invalid('待交互来源无效')
        with self.store.transaction():
            active = set()
            for row in items:
                if (not isinstance(row, dict) or set(row) != {'session_id','interaction_id','kind','title','body'}
                        or row['session_id'] not in observed or row['kind'] not in {'question','approval','plan-review'}
                        or any(not isinstance(row[k], str) or not 1 <= len(row[k]) <= 1000 for k in row)):
                    raise Invalid('待交互记录无效')
                key = f'session:{row["session_id"]}:{row["interaction_id"]}'
                active.add(self.upsert(principal, key, row['interaction_id'], row['kind'], row['title'], row['body'],
                                       session_id=row['session_id'], interaction_id=row['interaction_id']))
            for row in self.store._connect().execute("SELECT * FROM notification_attention WHERE principal=? AND source_kind='session' AND status='pending'", (principal,)).fetchall():
                if row['session_id'] in observed and row['id'] not in active:
                    self.store._connect().execute("UPDATE notification_attention SET status='resolved',updated_at=? WHERE id=?", (self.core.repo.clock(), row['id']))
        return {'ok': True}

    def list(self, principal):
        rows = self.store._connect().execute("SELECT * FROM notification_attention WHERE principal=? AND status='pending' ORDER BY created_at,id", (principal,)).fetchall()
        deliveries=lambda ident:[dict(q) for q in self.store._connect().execute('SELECT channel,status,detail,updated_at FROM notification_queue WHERE attention_id=? AND principal=? ORDER BY updated_at DESC',(ident,principal))]
        return {'items': [dict(r)|{'source_available':self.live(r),'deliveries':deliveries(r['id'])} for r in rows],
                'complete':all(self.live(r) for r in rows)}

    def respond(self, principal, ident, action, request_key=None):
        if not isinstance(ident,str) or not re.fullmatch(r'ATN_[a-f0-9]{32}',ident) or not isinstance(action,str) or action not in {'view', 'snooze', 'ignore'}:
            raise Invalid('提醒操作无效')
        with self.store.transaction():
            self.sync_mandates()
            db, now = self.store._connect(), self.core.repo.clock()
            fingerprint = hashlib.sha256(canonical([ident, action]).encode()).hexdigest()
            old = db.execute('SELECT * FROM notification_response_commands WHERE principal=? AND request_key=?', (principal, request_key)).fetchone() if request_key else None
            if old:
                if old['fingerprint'] != fingerprint: raise Conflict('提醒操作标识已用于其他操作')
                return json.loads(old['receipt'])
            row = db.execute('SELECT * FROM notification_attention WHERE id=? AND principal=?', (ident, principal)).fetchone()
            if not row: raise Missing('待处理事项不存在')
            if action=='ignore' and row['source_kind']=='session':
                raise Invalid('请回到原对话回答或取消；忽略提醒不能代替原生确认')
            if row['status'] == 'pending':
                db.execute('UPDATE notification_attention SET seen_at=?,snooze_until=?,status=?,updated_at=? WHERE id=?',
                           (now, now + 3600 if action == 'snooze' else row['snooze_until'], 'ignored' if action == 'ignore' else 'pending', now, ident))
                if action in {'snooze','ignore'}:
                    db.execute("UPDATE notification_queue SET status='cancelled',detail='用户已调整提醒安排',updated_at=? WHERE attention_id=? AND status IN ('queued','deferred','retry')",(now,ident))
            result = dict(db.execute('SELECT * FROM notification_attention WHERE id=?', (ident,)).fetchone())
            if request_key:
                db.execute('INSERT INTO notification_response_commands VALUES(?,?,?,?)', (principal, request_key, fingerprint, canonical(result)))
            return result

    def live(self, row):
        if not row or row['status'] != 'pending': return False
        now = self.core.repo.clock()
        return not (row['source_kind'] == 'session' and now - row['source_checked_at'] > 30)

    def enqueue(self):
        db, now = self.store._connect(), self.core.repo.clock()
        for r in db.execute("SELECT * FROM notification_attention WHERE status='pending'").fetchall():
            if not self.live(r): continue
            if r['snooze_until'] and r['snooze_until'] > now: continue
            if r['snooze_until']:
                db.execute('UPDATE notification_attention SET snooze_until=NULL,round=round+1 WHERE id=?', (r['id'],))
                r = db.execute('SELECT * FROM notification_attention WHERE id=?', (r['id'],)).fetchone()
            cfg = self.n.config(r['principal'])
            if not cfg['enabled']: continue
            key = f'attention:{r["id"]}:{r["round"]}'
            for channel in cfg['channels']:
                if channel not in CHANNELS: continue
                # unknown 和在途属于同一事实，稍后提醒或渠道变更也不能把它们当作失败重发。
                if db.execute("SELECT 1 FROM notification_queue WHERE attention_id=? AND channel=? AND status IN ('unknown','in_flight')", (r['id'], channel)).fetchone(): continue
                db.execute(
                    "INSERT OR IGNORE INTO notification_queue("
                    "decision_id,principal,source_kind,source_id,mandate_id,revision,generation,"
                    "channel,status,eligible_at,expires_at,updated_at,created_at,config_revision,priority,"
                    "priority_version,attention_id,title,body"
                    ") VALUES(?,?,'attention',?,?,?,?,?,'queued',?,?,?,?,?,90,'unified-v1',?,?,?)",
                    (
                        key, r['principal'], r['id'], r['mandate_id'] or '',
                        r['revision'] or 0, r['generation'] or 0, channel, now,
                        now + 315360000, now, now,
                        self.n.channel_revision(r['principal'], channel),
                        r['id'], r['title'], r['body'],
                    ),
                )
                db.execute("UPDATE notification_queue SET status='queued',detail='',config_revision=?,updated_at=? WHERE decision_id=? AND channel=? AND status='cancelled' AND attempts=0",
                           (self.n.channel_revision(r['principal'],channel), now, key, channel))
