import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {storageSnapshot} from '../scripts/plugin-storage-snapshot.mjs'
test('temporary directory removed after enumeration does not abort storage observation',async()=>{
 const root=await mkdtemp(join(tmpdir(),'huohuo-storage-race-'))
 try{
  await mkdir(join(root,'spill'));await writeFile(join(root,'spill','temporary'),'discarded');await writeFile(join(root,'audit.jsonl'),'safe')
  const result=await storageSnapshot(root,{beforeDirectory:async(dir,relative)=>{if(relative==='spill')await rm(dir,{recursive:true})}})
  assert.deepEqual(result,{files:1,bytes:4,logs:4,databases:0,hostState:0})
 }finally{await rm(root,{recursive:true,force:true})}
})
test('missing root fails and symlinked external files are not counted',async()=>{
 const root=await mkdtemp(join(tmpdir(),'huohuo-storage-boundary-'))
 try{
  await mkdir(join(root,'owned'));await writeFile(join(root,'outside'),'excluded');await symlink(join(root,'outside'),join(root,'owned','link'))
  assert.equal((await storageSnapshot(join(root,'owned'))).files,0)
  await assert.rejects(storageSnapshot(join(root,'absent')),{code:'ENOENT'})
 }finally{await rm(root,{recursive:true,force:true})}
})
