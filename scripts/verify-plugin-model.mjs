// Controlled local acceptance only. Reads credentials generated in this test's fresh home.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const root = process.env.HUOHUO_SPIKE_ROOT
assert.ok(root?.startsWith('/private/tmp/huohuo-plugin-phase3'))
const runtime = JSON.parse(await readFile(join(root, 'runtime.json'), 'utf8'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
const auth = await fetch(runtime.launchUrl, { redirect: 'manual' })
const cookie = auth.headers.getSetCookie().map(x => x.split(';')[0]).join('; ')
assert.ok(cookie)
async function api(path, body) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.user_token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  assert.ok(response.ok, `${path}: ${response.status}`)
  return response.json()
}
async function selection(body) {
  const response = await fetch(new URL('/api/huohuo-phase3-test', runtime.launchUrl), {
    method: body ? 'POST' : 'GET', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  })
  assert.ok(response.ok, `selection: ${response.status}`)
  return response.json()
}
let proofOffset = 0
async function proof() { return (await readFile(join(root, 'host-model-proof.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse).slice(proofOffset) }
async function wait(check, label) {
  for (let i = 0; i < 200; i++) { const result = await check(); if (result) return result; await delay(250) }
  throw new Error('Timed out: ' + label)
}
if (process.argv.includes('--restart')) {
  const saved=JSON.parse(await readFile(join(root,'phase3-evidence.json'),'utf8'))
  const count=(await proof()).length
  for (const previous of saved.results) {
    const value=await api('/executions/'+previous.execution_id)
    assert.equal(value.status,previous.status)
    assert.deepEqual(value.result,previous.result)
    assert.equal((await api('/executions/'+previous.execution_id+'/events')).length,previous.events)
  }
  assert.equal((await selection()).model,'B')
  await delay(2000)
  assert.equal((await proof()).length,count)
  await writeFile(join(root,'phase3-restart-evidence.json'),JSON.stringify({passed:true,executions:saved.results.length,default_model:'B',no_replay:true,host_pid:runtime.pid}),{mode:0o600})
  console.log('PASS: all model outcomes and default B persisted without replay.')
  process.exit(0)
}
const run = Date.now(), results = []
async function create(marker) {
  const body = { request_key: `phase3-${run}-${marker}`, scope: { entity_id: 'SEC:CN:A:600519', exchange: 'SSE', operation: 'quote_snapshot' }, question: marker + ' 解释合成报价与资料限制。' }
  const task = await api('/executions', body)
  assert.equal((await api('/executions', body)).execution_id, task.execution_id)
  return { ...task, body }
}
async function finish(task, expected) {
  const value = await wait(async () => { const value = await api('/executions/' + task.execution_id); return !['queued','running'].includes(value.status) && value }, task.body.question)
  assert.equal(value.status, expected, JSON.stringify(value.result))
  assert.equal((await api('/executions', task.body)).execution_id, value.execution_id)
  const events = await api('/executions/' + value.execution_id + '/events')
  const evidence = await api('/executions/' + value.execution_id + '/evidence')
  results.push({ marker: task.body.question.split(' ')[0], execution_id: value.execution_id, status: value.status, result: value.result, events: events.length, evidence: evidence.length })
  console.log('PASS:', results.at(-1).marker, value.status)
  return value
}
proofOffset = (await proof()).length
await selection({model:'A',release:false})
const held = await create('PHASE3_HOLD')
await wait(async () => (await proof()).some(x => x.question === 'PHASE3_HOLD'), 'held model A')
assert.equal((await selection({model:'B'})).model,'B')
await selection({release:true})
await finish(held,'succeeded')
await finish(await create('PHASE3_NEXT'),'succeeded')
const calls = await proof()
for (const [marker,model,effort] of [['PHASE3_HOLD','A','deep'],['PHASE3_NEXT','B','low']]) {
  const matching = calls.filter(x => x.question === marker)
  assert.ok(matching.length >= 6)
  assert.ok(matching.every(x => x.model === model && x.effort === effort && x.maxTokens === 1024 && x.pid === runtime.pid))
  for (const tool of ['bash','web_fetch','subagent','write']) assert.ok(matching.at(-1).calls.some(x => x.id === tool && x.error))
}
for (const marker of ['MISSING_CREDENTIAL','RATE_LIMIT','NETWORK','CONTEXT_WINDOW_EXCEEDED','TRUNCATED','MAX_TOKENS']) await finish(await create('PHASE3_' + marker),'failed')
await selection({model:'missing-adapter'})
await finish(await create('PHASE3_NO_ADAPTER'),'failed')
await selection({model:'B'})
const cancelled = await create('PHASE3_CANCEL')
await wait(async () => (await proof()).some(x => x.question === 'PHASE3_CANCEL'), 'cancellable dispatch')
const running = await api('/executions/' + cancelled.execution_id)
await api('/executions/' + cancelled.execution_id + '/cancel', {request_key:`phase3-cancel-${run}`,expected_revision:running.revision})
await finish(cancelled,'cancelled')
await wait(async () => (await readFile(join(root,'host-model-proof.jsonl.cancelled'),'utf8').catch(()=>'' )).includes('cancelled'), 'host abort propagation')
await finish(await create('PHASE3_RECOVERED'),'succeeded')
const finalProof = await proof()
for (const marker of ['MISSING_CREDENTIAL','RATE_LIMIT','NETWORK','CONTEXT_WINDOW_EXCEEDED','CANCEL']) assert.equal(finalProof.filter(x => x.question === 'PHASE3_' + marker).length,1, 'no implicit retry: ' + marker)
const observation = await readFile(join(runtime.instance,'model-observations.jsonl'),'utf8')
assert.ok(!observation.includes('FAKE_SECRET_DO_NOT_FORWARD'))
assert.ok(!JSON.stringify(results).includes('FAKE_SECRET_DO_NOT_FORWARD'))
await writeFile(join(root,'phase3-evidence.json'),JSON.stringify({passed:true,real_model:'not-tested',host_pid:runtime.pid,selection:await selection(),results,model_calls:finalProof,observations:observation.trim().split('\n').map(JSON.parse)},null,2),{mode:0o600})
console.log('PASS: host selection snapshot, metadata, restricted tools, failures, cancellation, recovery, no replay; real model not tested.')
