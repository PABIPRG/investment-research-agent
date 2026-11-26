import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {setTimeout as delay} from 'node:timers/promises'
import {workerLoop} from '../distribution/worker.js'
import type {Instance} from '../distribution/instance.js'

test('slow discovery and held research do not block strategy or notifications; all lanes stop together', async () => {
  const abort=new AbortController(), lanes=new Set<string>()
  let notifications=0, research=false, strategy=false, discoveryClosed=false
  const server=createServer(async(req,res)=>{
    let raw='';for await(const part of req)raw+=part
    if(req.url==='/worker/discover') {
      res.on('close',()=>{discoveryClosed=true})
      return // Deliberately slow external source, never completes on its own.
    }
    const body=JSON.parse(raw)
    let result: unknown={}
    if(req.url==='/worker/notifications/tick')notifications++
    if(req.url==='/worker/claim'){
      const lane=body.lane??'research'; result=lanes.has(lane)?null:{attempt_id:lane,action:'candidate'};lanes.add(lane)
    }
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result))
  })
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const config={host:'127.0.0.1',port:(server.address() as any).port,worker_token:'synthetic-local-only'} as Instance
  const loop=workerLoop(config,abort.signal,undefined,{
    research:async(_config,job,signal)=>{assert.equal(job.attempt_id,'research');research=true;await delay(5000,undefined,{signal}).catch(()=>{});return 'uncertain'},
    strategy:async(_config,job)=>{assert.equal(job.attempt_id,'strategy');strategy=true;return 'completed'},
  })
  try {
    for(let i=0;i<100&&!(research&&strategy&&notifications>=2);i++)await delay(20)
    assert.ok(research&&strategy);assert.ok(notifications>=2);assert.equal(discoveryClosed,false)
  } finally {
    abort.abort();await loop
    for(let i=0;i<20&&!discoveryClosed;i++)await delay(10)
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))
  }
  assert.equal(discoveryClosed,true)
  const count=notifications;await delay(30);assert.equal(notifications,count)
})
