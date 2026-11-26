import {readdir,lstat} from 'node:fs/promises'
import {join} from 'node:path'
// A disappearing child is normal for live temporary files; a missing root is not.
export async function storageSnapshot(root,{beforeDirectory=async()=>{}}={}){
 const totals={files:0,bytes:0,logs:0,databases:0,hostState:0}
 async function walk(dir,rel=''){
  await beforeDirectory(dir,rel)
  let entries;try{entries=await readdir(dir,{withFileTypes:true})}catch(error){if(error.code==='ENOENT'&&rel)return;throw error}
  for(const e of entries){
   if(e.isSymbolicLink())continue
   const p=join(dir,e.name),r=join(rel,e.name)
   if(e.isDirectory()){await walk(p,r);continue}
   let s;try{s=await lstat(p)}catch(error){if(error.code==='ENOENT')continue;throw error}
   if(s.isSymbolicLink())continue
   totals.files++;totals.bytes+=s.size
   if(/\.(?:log|jsonl)$/.test(r))totals.logs+=s.size
   if(/\.(?:db|sqlite3?)(?:-(?:wal|shm))?$/.test(r))totals.databases+=s.size
   if(r.startsWith('dsh/')&&!r.includes('/huohuo-data/')&&!r.includes('/node_modules/'))totals.hostState+=s.size
  }
 }
 await walk(root);return totals
}
