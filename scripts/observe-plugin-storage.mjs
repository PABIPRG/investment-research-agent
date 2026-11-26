// Supplement the bounded run with full isolated-home storage accounting, without following symlinks.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {storageSnapshot} from './plugin-storage-snapshot.mjs'
const root=resolve('artifacts/huohuo-plugin-phase5-soak8-private'),out=resolve('artifacts/single-plugin-phase8')
const json=async p=>JSON.parse(await readFile(p,'utf8')),run=await json(join(root,'soak-progress.json'))
let samples=[],resumedFailure
if(process.argv.includes('--resume')){
 const previous=await json(join(out,'storage.json'));assert.equal(previous.status,'failed');assert.ok(previous.reason.startsWith('ENOENT:'));samples=previous.samples;resumedFailure={kind:'temporary-directory-removed-during-scan',afterElapsedMs:samples.at(-1).elapsedMs};await writeFile(join(out,'storage-interrupted.json'),JSON.stringify({...previous,reason:resumedFailure.kind},null,2))
}
async function sample(){return {elapsedMs:Date.now()-run.started,...await storageSnapshot(root)}}

try{
 while(!samples.length||resumedFailure&&!resumedFailure.resumedAtElapsedMs||Date.now()<run.started+61*60000){
  const next=await sample();if(resumedFailure&&!resumedFailure.resumedAtElapsedMs)resumedFailure.resumedAtElapsedMs=next.elapsedMs;samples.push(next);await writeFile(join(out,'storage-progress.json'),JSON.stringify({status:'running',samples},null,2))
  let finished;try{finished=await json(join(out,'stability.json'))}catch(e){if(e.code!=='ENOENT')throw e}
  if(finished?.status==='passed')break
  await delay(30000)
 }
 const first=samples[0],last=samples.at(-1),growth=Object.fromEntries(['files','bytes','logs','databases','hostState'].map(k=>[k,last[k]-first[k]]))
 assert.equal((await json(join(out,'stability.json'))).status,'passed')
 assert.ok(growth.bytes<64*1024*1024,'isolated-home growth exceeded 64 MiB');assert.ok(growth.files<2000,'isolated-home file growth exceeded 2000')
 await writeFile(join(out,'storage.json'),JSON.stringify({status:'passed',symlinksFollowed:false,baselineElapsedMs:first.elapsedMs,resumedFailure,growth,samples},null,2));console.log('PASS full isolated-home storage accounting')
}catch(e){await writeFile(join(out,'storage.json'),JSON.stringify({status:'failed',reason:String(e.message),samples},null,2));throw e}
