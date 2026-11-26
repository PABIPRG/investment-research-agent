import test from 'node:test'
import assert from 'node:assert/strict'
import {runtimeOwners} from '../product/dsh-plugin/runtime-owner.js'

test('concurrent acquirers waiting on teardown share exactly one replacement generation',async()=>{
 let finish!:()=>void,created=0,closed=0
 const pending=new Promise<void>(resolve=>{finish=resolve})
 const acquire=runtimeOwners<{close():Promise<void>}>()
 const create=()=>{const generation=++created;return {close:async()=>{closed++;if(generation===1)await pending}}}
 const first=await acquire('data',create),same=await acquire('data',create)
 assert.equal(first.runtime,same.runtime)
 await first.release();assert.equal(closed,0)
 const closing=same.release(),a=acquire('data',create),b=acquire('data',create)
 finish();await closing
 const [nextA,nextB]=await Promise.all([a,b])
 assert.equal(created,2);assert.equal(nextA.runtime,nextB.runtime)
 await nextA.release();await nextA.release();assert.equal(closed,1)
 const nextC=await acquire('data',create);assert.equal(nextB.runtime,nextC.runtime)
 await nextB.release();assert.equal(closed,1)
 await nextC.release();assert.equal(closed,2)
})

test('50 reload generations preserve one owner with 32 concurrent consumers and duplicate releases', async () => {
  let created = 0, live = 0, peak = 0, closed = 0
  const acquire = runtimeOwners<{ close(): Promise<void> }>()
  const create = () => {
    created++; peak = Math.max(peak, ++live)
    return { async close() { await new Promise(resolve => setTimeout(resolve, 1)); live--; closed++ } }
  }
  let current = [await acquire('data', create)]
  for (let generation = 0; generation < 50; generation++) {
    const stopping = Promise.all(current.flatMap(value => [value.release(), value.release()]))
    const replacing = Promise.all(Array.from({ length: 32 }, () => acquire('data', create)))
    await stopping
    current = await replacing
    assert.ok(current.every(value => value.runtime === current[0].runtime))
  }
  await Promise.all(current.map(value => value.release()))
  assert.equal(created, 51); assert.equal(closed, 51); assert.equal(live, 0); assert.equal(peak, 1)
})
