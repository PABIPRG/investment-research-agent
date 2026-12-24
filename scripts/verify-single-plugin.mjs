import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const root = process.env.HUOHUO_SPIKE_ROOT
assert.ok(root && /^\/(?:private\/)?tmp\/huohuo-[^/]+$/.test(resolve(root)), 'Set HUOHUO_SPIKE_ROOT to an explicitly prepared isolated consumer; see docs/单插件本地组合验证.md')
const runtime = JSON.parse(await readFile(join(root, 'runtime.json'), 'utf8'))
assert.equal(runtime.environment, 'controlled local single-plugin spike')
assert.equal(runtime.root, resolve(root))
assert.ok(['web', 'huohuo'].some(name => runtime.profile === join(resolve(root), 'dsh/profiles', name)))
assert.equal(runtime.instance, join(runtime.profile, 'huohuo-data'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.user_token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  assert.ok(response.ok, `${path}: ${response.status}`)
  return response.json()
}
if (process.argv.includes('--restart')) {
  const before = JSON.parse(await readFile(join(root, 'research-evidence.json'), 'utf8'))
  const result = await api('/executions/' + before.execution_id)
  const events = await api('/executions/' + before.execution_id + '/events')
  assert.equal(result.status, 'succeeded')
  assert.equal(events.length, before.event_count)
  assert.equal(config.principal, before.principal)
  assert.deepEqual(result.result, before.result)
  assert.deepEqual(events, before.events)
  assert.deepEqual(await api('/executions/' + before.execution_id + '/evidence'), before.evidence)
  await writeFile(join(root, 'restart-evidence.json'), JSON.stringify({ passed: true, execution_id: before.execution_id,
    event_count: events.length, same_principal: true, same_result: JSON.stringify(result.result) === JSON.stringify(before.result),
    dsh_pid: runtime.pid, sidecar_pid: JSON.parse(await readFile(join(runtime.instance, 'status.json'))).pid }), { mode: 0o600 })
  console.log('PASS: same identity, succeeded result, no extra execution events after restart.')
} else {
  const body = { request_key: process.env.HUOHUO_SPIKE_REQUEST_KEY ?? 'single-plugin-spike-research-v2', scope: { entity_id: 'SEC:CN:A:600519', exchange: 'SSE', operation: 'quote_snapshot' }, question: '解释本次合成报价及资料限制。' }
  const task = await api('/executions', body)
  assert.equal((await api('/executions', body)).execution_id, task.execution_id)
  let result
  for (let i = 0; i < 120; i++) {
    result = await api('/executions/' + task.execution_id)
    if (!['queued', 'running'].includes(result.status)) break
    await delay(500)
  }
  assert.equal(result.status, 'succeeded', JSON.stringify(result.result))
  const evidence = await api('/executions/' + task.execution_id + '/evidence')
  assert.ok(evidence.length > 0)
  const events = await api('/executions/' + task.execution_id + '/events')
  const proof = (await readFile(join(root, 'host-model-proof.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  const research = proof.filter(x => x.pid === runtime.pid && x.tools.length === 1 && x.tools[0] === 'read_security_snapshot')
  assert.ok(research.length >= 6)
  assert.ok(research.every(x => x.pid === runtime.pid && x.provider === 'single-plugin-fixture' && x.model === 'controlled-host'))
  const blocked = research.at(-1).calls.filter(x => x.error).map(x => x.id)
  for (const tool of ['bash', 'web_fetch', 'subagent', 'write']) assert.ok(blocked.includes(tool))
  await writeFile(join(root, 'research-evidence.json'), JSON.stringify({ passed: true, execution_id: result.execution_id,
    principal: config.principal, result: result.result, event_count: events.length, evidence_count: evidence.length, events, evidence,
    model_calls: research.length, host_pid: runtime.pid, blocked, standalone_product: false }, null, 2), { mode: 0o600 })
  console.log('PASS: installed plugin → real SDK → host configured model → scoped tool → real SQLite evidence/result; forbidden tools rejected.')
}
