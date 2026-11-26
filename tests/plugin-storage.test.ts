import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,readdir,lstat,utimes,symlink,link,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PluginLogs,retainEnvironments} from '../distribution/plugin-storage.js'
const key=(n:number)=>n.toString(16).padStart(64,'0')
async function fixture(t:any){const root=await mkdtemp(join(tmpdir(),'huohuo-retention-'));t.after(()=>rm(root,{recursive:true,force:true}));return root}
test('concurrent diagnostic flood stays bounded and never touches business evidence',async t=>{
 const root=await fixture(t);await writeFile(join(root,'business.sqlite3'),'BUSINESS');await writeFile(join(root,'evidence.json'),'EVIDENCE')
 const logs=new PluginLogs(root,{fileBytes:128,archives:3,entryBytes:64,queueBytes:1024})
 for(let round=0;round<10;round++)await Promise.all(Array.from({length:100},()=>logs.append('observations.jsonl','0123456789\n')))
 await logs.drain();let bytes=0
 for(const name of await readdir(root))if(name.startsWith('observations.')){const s=await lstat(join(root,name));assert.ok(s.size<=128);bytes+=s.size;if(process.platform!=='win32')assert.equal(s.mode&0o777,0o600)}
 assert.ok(bytes<=512);assert.ok(logs.stats.dropped>0);assert.ok(logs.stats.rotations>0)
 assert.equal(await readFile(join(root,'business.sqlite3'),'utf8'),'BUSINESS');assert.equal(await readFile(join(root,'evidence.json'),'utf8'),'EVIDENCE')
})
test('oversized legacy log and entries are bounded; links cannot modify another file',async t=>{
 const root=await fixture(t);await writeFile(join(root,'prepare.log'),'x'.repeat(1000))
 const logs=new PluginLogs(root,{fileBytes:128,archives:3,entryBytes:64,queueBytes:1024})
 await logs.append('prepare.log','y'.repeat(200));assert.equal((await lstat(join(root,'prepare.log.1'))).size,128)
 assert.ok((await lstat(join(root,'prepare.log'))).size<=128)
 await writeFile(join(root,'protected'),'EVIDENCE');await link(join(root,'protected'),join(root,'sidecar.log'))
 await logs.append('sidecar.log','overwrite');assert.equal(await readFile(join(root,'protected'),'utf8'),'EVIDENCE');assert.equal(logs.stats.errors,1)
})
async function env(root:string,n:number,old=true){const p=join(root,'environments',key(n));await mkdir(p,{recursive:true});await writeFile(join(p,'pyvenv.cfg'),'fixture');await writeFile(join(p,'complete.json'),JSON.stringify({key:key(n),identity:'fixture',requirements:key(99)}));if(old)await utimes(join(p,'complete.json'),new Date(0),new Date(0));return p}
async function pointers(root:string){await writeFile(join(root,'active-release.json'),JSON.stringify({environment:key(1),release:{id:'active'}}));await writeFile(join(root,'previous-release.json'),JSON.stringify({environment:key(2),release:{id:'previous'}}))}
test('old completed environments expire while active, rollback, current and unknown data survive',async t=>{
 const root=await fixture(t);await pointers(root)
 for(let n=1;n<=5;n++)await env(root,n,n!==5)
 const unknown=await env(root,6);await writeFile(join(unknown,'business.sqlite3'),'never delete')
 await mkdir(join(root,'runs'));await writeFile(join(root,'runs','assembly.json'),'receipt')
 const result=await retainEnvironments(root,key(3));assert.equal(result.removed,1)
 assert.deepEqual((await readdir(join(root,'environments'))).sort(),[1,2,3,5,6].map(key))
 assert.equal(await readFile(join(unknown,'business.sqlite3'),'utf8'),'never delete');assert.equal(await readFile(join(root,'runs','assembly.json'),'utf8'),'receipt')
 assert.equal((await retainEnvironments(root,key(3))).removed,0)
})
test('missing or corrupt release pointers fail closed',async t=>{
 const root=await fixture(t);await env(root,4)
 assert.equal((await retainEnvironments(root,key(3))).reason,'release-pointer-unconfirmed')
 await pointers(root);await writeFile(join(root,'previous-release.json'),'{broken')
 assert.equal((await retainEnvironments(root,key(3))).reason,'release-pointer-unconfirmed');assert.ok(await lstat(join(root,'environments',key(4))))
})
test('symlink environment and malformed completion marker remain untouched',async t=>{
 const root=await fixture(t);await pointers(root);const outside=await fixture(t);await writeFile(join(outside,'evidence'),'kept');await mkdir(join(root,'environments'))
 await symlink(outside,join(root,'environments',key(7)),process.platform==='win32'?'junction':'dir')
 const bad=await env(root,8);await writeFile(join(bad,'complete.json'),'{}')
 assert.equal((await retainEnvironments(root,key(3))).removed,0);assert.equal(await readFile(join(outside,'evidence'),'utf8'),'kept')
})
