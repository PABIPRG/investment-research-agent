import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PluginRuntime} from '../product/dsh-plugin/runtime.js'
function fixture() {
  // Exercise the real state transitions without preparing Python or starting any child.
  const runtime=Object.create(PluginRuntime.prototype) as any
  let settle!:()=>void, starts=0
  runtime.root=join(tmpdir(),'huohuo-control-uncreated-'+randomUUID());runtime.state={status:'failed'};runtime.abort=new AbortController()
  runtime.ready=new Promise<void>(resolve=>{settle=resolve})
  runtime.logs={drain:async()=>{}};runtime.unlock=async()=>{};runtime.record=async()=>{};runtime.stopChildren=async()=>{}
  runtime.start=()=>{starts++;return Promise.resolve()}
  return {runtime,settle,starts:()=>starts}
}
test('cancel immediately after retry cancels the replacement generation before it starts',async()=>{
  const f=fixture(),retry=f.runtime.retry(),cancel=f.runtime.cancelPreparation()
  f.settle();await Promise.all([retry,cancel])
  assert.equal(f.runtime.abort.signal.aborted,true)
  assert.equal(f.starts(),0)
  assert.equal(f.runtime.state.status,'stopped')
})
test('close immediately after retry prevents replacement startup and releases ownership',async()=>{
  const f=fixture(),retry=f.runtime.retry(),close=f.runtime.close()
  f.settle();await Promise.all([retry,close])
  assert.equal(f.starts(),0);assert.equal(f.runtime.state.status,'stopped')
  assert.equal(f.runtime.unlock,undefined)
})
test('simultaneous retries start only once',async()=>{
  const f=fixture(),first=f.runtime.retry()
  await assert.rejects(f.runtime.retry(),/当前状态/)
  f.settle();await first;await f.runtime.ready
  assert.equal(f.starts(),1);assert.equal(f.runtime.abort.signal.aborted,false)
})

test('completed cancellation clears the aborted-attempt error while retaining upgrade context', async () => {
  const f = fixture()
  f.runtime.state = { status: 'preparing', preparationMode: 'upgrade', dependenciesReused: 45 }
  const cancelled = f.runtime.cancelPreparation()
  f.runtime.state = { ...f.runtime.state, status: 'failed', error: 'aborted command' }
  f.settle(); await cancelled
  assert.equal(f.runtime.state.status, 'stopped')
  assert.equal(f.runtime.state.error, undefined)
  assert.equal(f.runtime.state.preparationMode, 'upgrade')
  assert.equal(f.runtime.state.dependenciesReused, 45)
})

test('post-install stages retain completion while retry clears it', async () => {
  const f = fixture()
  f.runtime.state = { status: 'preparing', stage: '检查依赖版本与可用性', dependenciesInstalled: true, dependencyCount: 4, dependenciesReused: 45, preparationMode: 'upgrade' }
  await f.runtime.stage('启动业务组件')
  assert.equal(f.runtime.state.dependenciesInstalled, true)
  assert.equal(f.runtime.state.dependencyCount, 4)
  assert.equal(f.runtime.state.dependenciesReused, 45)
  assert.equal(f.runtime.state.preparationMode, 'upgrade')
  f.runtime.state.status = 'failed'
  const retry = f.runtime.retry()
  assert.equal(f.runtime.state.dependenciesInstalled, undefined)
  assert.equal(f.runtime.state.dependenciesReused, undefined)
  assert.equal(f.runtime.state.preparationMode, 'upgrade')
  f.settle(); await retry
})
