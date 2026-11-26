// Operates only on the explicit isolated consumer created for this acceptance run.
import assert from 'node:assert/strict'
import { readFile, writeFile, appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { execFile, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
const root = process.env.HUOHUO_SPIKE_ROOT
if (!root || !resolve(root).startsWith('/private/tmp/huohuo-')) throw Error('Explicit isolated root required')
const info = JSON.parse(await readFile(join(root, 'runtime.json')))
const state = () => readFile(join(info.instance, 'status.json'), 'utf8').then(JSON.parse)
const save = (name, value) => writeFile(join(root, name + '-evidence.json'), JSON.stringify({ ...value, checkedAt: new Date().toISOString() }, null, 2), { mode: 0o600 })
const before = await state()
assert.equal(before.status, 'ready')
const action = process.argv[2]
if (action === 'reload') {
  await appendFile(join(info.profile, 'cordis.patch.yml'), `\n- id: huohuo-dsh-connection\n  config:\n    acceptanceReload: ${Date.now()}\n`)
  let next
  for (let n = 0; n < 150; n++) { await delay(200); next = await state(); if (next.status === 'ready' && next.pid !== before.pid) break }
  assert.equal(next.status, 'ready'); assert.notEqual(next.pid, before.pid)
  assert.throws(() => process.kill(before.pid, 0), /ESRCH/); process.kill(info.pid, 0)
  await save('reload', { passed: true, host_pid: info.pid, old_sidecar_gone: true, new_pid: next.pid })
} else if (action === 'duplicate') {
  const child = spawn(process.execPath, [join(root, 'host/node_modules/@deepseek-ai/dsh/lib/bin.js'), '--profile', 'web', '--patch', join(root, 'controlled.patch.yml'), '--host', '127.0.0.1', '--port', process.env.HUOHUO_DUPLICATE_PORT ?? '19259', '--no-open'], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: join(root, 'home'), TMPDIR: root, DSH_HOME: join(root, 'dsh'), DSH_TELEMETRY_DISABLED: '1', HUOHUO_PLUGIN_MANAGED_PYTHON: '1' },
  })
  let output = ''; child.stdout.on('data', value => { output += value }); child.stderr.on('data', value => { output += value })
  try {
    let url
    for (let n = 0; n < 100; n++) { url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s\u001b]+/)?.[0]; if (url) break; await delay(100) }
    assert.ok(url)
    const login = await fetch(url, { redirect: 'manual' })
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    let rejected
    for (let n = 0; n < 40; n++) { rejected = await (await fetch(new URL('/api/huohuo-dsh/connection', url), { headers: { Cookie: cookie } })).json(); if (rejected.status === 'failed') break; await delay(100) }
    assert.equal(rejected.status, 'failed'); assert.equal(rejected.retryable, false)
    assert.deepEqual(await state(), before); process.kill(before.pid, 0)
    await save('duplicate', { passed: true, rejected_status: rejected.status, original_owner_unchanged: true })
  } finally { child.kill('SIGTERM'); await new Promise(resolve => child.once('close', resolve)) }
} else if (action === 'crash') {
  process.kill(before.pid, 'SIGKILL')
  let next
  for (let n = 0; n < 100; n++) { await delay(100); next = await state(); if (next.status === 'failed') break }
  assert.equal(next.status, 'failed'); assert.equal(next.retryable, true)
  await save('crash', { passed: true, sidecar_gone: true, failure_visible: true, host_still_alive: true })
  process.kill(info.pid, 0)
} else if (action === 'hold-crash') {
  const config = JSON.parse(await readFile(join(info.instance, 'instance.json')))
  const response = await fetch(`http://127.0.0.1:${config.port}/executions`, { method: 'POST', headers: { Authorization: `Bearer ${config.user_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ request_key: randomUUID(), scope: { entity_id: 'SEC:CN:A:600519', exchange: 'SSE', operation: 'quote_snapshot' }, question: 'SPIKE_HOLD_UNTIL_STOP' }) })
  assert.ok(response.ok); const execution = await response.json()
  for (let n = 0; n < 150; n++) { try { await readFile(join(root, 'host-model-proof.jsonl.held')); break } catch { await delay(100) } }
  await readFile(join(root, 'host-model-proof.jsonl.held'))
  const { stdout } = await promisify(execFile)('ps', ['-axo', 'pid=,ppid='])
  const processes = stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number))
  const descendants = new Set([info.pid])
  for (let count = 0; count < 10; count++) for (const [pid, parent] of processes) if (descendants.has(parent)) descendants.add(pid)
  assert.ok(descendants.size >= 3)
  process.kill(info.pid, 'SIGKILL')
  let alive = []
  for (let n = 0; n < 150; n++) { alive = [...descendants].filter(pid => { try { process.kill(pid, 0); return true } catch { return false } }); if (!alive.length) break; await delay(100) }
  await save('host-crash', { passed: !alive.length, execution_id: execution.execution_id, descendants: [...descendants], remaining: alive })
  assert.deepEqual(alive, [])
} else if (action === 'recover-held') {
  const saved = JSON.parse(await readFile(join(root, 'host-crash-evidence.json')))
  const config = JSON.parse(await readFile(join(info.instance, 'instance.json')))
  const request = async path => (await fetch(`http://127.0.0.1:${config.port}${path}`, { headers: { Authorization: `Bearer ${config.user_token}` } })).json()
  const result = await request('/executions/' + saved.execution_id)
  assert.equal(result.status, 'interrupted')
  const events = await request('/executions/' + saved.execution_id + '/events')
  await delay(2000)
  assert.deepEqual(await request('/executions/' + saved.execution_id + '/events'), events)
  await save('lease-recovery', { passed: true, execution_id: saved.execution_id, status: result.status, event_count: events.length, no_replay: true })
} else if (action === 'snapshot') {
  const current = JSON.parse(await readFile(join(info.instance, 'active-release.json')))
  const previous = JSON.parse(await readFile(join(info.instance, 'previous-release.json')))
  const preserved = JSON.parse(await readFile(join(root, 'restart-evidence.json')))
  await save(process.argv[3] ?? 'upgrade', { passed: preserved.passed && preserved.same_result, current: current.release.version, previous: previous.release.version, environment: current.environment, component: current.release.id, no_replay: true })
} else throw Error('Expected reload, duplicate, crash or snapshot')
console.log(`PASS: ${action}`)
