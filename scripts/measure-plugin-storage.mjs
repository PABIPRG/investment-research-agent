// Read file metadata only. Never reads configurations, credentials, database rows or document bodies.
import {readdir,lstat} from 'node:fs/promises'
import {resolve,join,isAbsolute} from 'node:path'
import {storageSnapshot} from './plugin-storage-snapshot.mjs'
const input=process.argv[2]
if(!input||!isAbsolute(input))throw Error('Pass an explicit absolute huohuo-data directory')
const root=resolve(input)
if((await lstat(root)).isSymbolicLink())throw Error('Use the explicit owned data directory, not a symlink')
const groups={environments:['environments'],cache:['cache','runtimes'],business:['business.sqlite3','business.sqlite3-wal','business.sqlite3-shm'],records:['runs','strategy-runs','sdk'],documents:['workspace','industry-chain','market'],diagnostics:['prepare.log','sidecar.log','observations.jsonl','model-observations.jsonl']}
const totals={};for(const key of Object.keys(groups))totals[key]={files:0,bytes:0};totals.other={files:0,bytes:0}
for(const entry of await readdir(root,{withFileTypes:true})){
 if(entry.isSymbolicLink())continue
 const group=Object.entries(groups).find(([key,names])=>names.includes(entry.name)||key==='diagnostics'&&names.some(n=>new RegExp('^'+n.replaceAll('.','\\.')+'\\.[1-3]$').test(entry.name)))?.[0]??'other'
 const p=join(root,entry.name);let v
 try{v=entry.isDirectory()?await storageSnapshot(p):{files:1,bytes:(await lstat(p)).size}}catch(e){if(e.code==='ENOENT')continue;throw e}
 totals[group].files+=v.files;totals[group].bytes+=v.bytes
}
console.log(JSON.stringify({scope:'explicit-plugin-data',metadataOnly:true,symlinksFollowed:false,groups:totals},null,2))
