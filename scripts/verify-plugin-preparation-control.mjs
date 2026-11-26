// Fault injection only into the explicitly named, current isolated test sidecar.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.match(root??'',/^\/private\/tmp\/huohuo-plugin-phase5-boundary[0-9a-z-]*$/)
const runtime=JSON.parse(await readFile(root+'/runtime.json'))
const auth=await fetch(runtime.launchUrl,{redirect:'manual'});assert.ok([302,303].includes(auth.status))
const cookie=auth.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')
async function state(action){const r=await fetch(new URL('/api/huohuo-dsh/connection',runtime.launchUrl),{method:action?'POST':'GET',headers:{Cookie:cookie,'Content-Type':'application/json'},body:action?JSON.stringify({action}):undefined});assert.ok(r.ok,`state ${r.status}`);return r.json()}
async function wait(status){for(let i=0;i<300;i++){const value=await state();if(value.status===status)return value;await delay(100)}throw Error('expected '+status)}
const ready=await wait('ready')
assert.ok(Number.isSafeInteger(ready.pid))
const {stdout}=await promisify(execFile)('ps',['-p',String(ready.pid),'-o','command='])
assert.ok(stdout.includes(root+'/dsh/profiles/web/huohuo-data/instance.json'));assert.ok(stdout.includes('phase5-sidecar.py'))
process.kill(ready.pid,'SIGTERM');await wait('failed')
await state('retry');await state('cancel')
assert.equal((await state()).status,'stopped')
await delay(500);assert.equal((await state()).status,'stopped')
await state('retry');await wait('ready')
await writeFile(root+'/preparation-control-evidence.json',JSON.stringify({status:'passed',failedThenRetryCancel:'stopped',nextRetry:'ready',rootScope:'isolated',realModel:false}),{mode:0o600})
console.log('PASS sidecar failure, preparation retry/cancel, no late readiness, subsequent retry ready')
