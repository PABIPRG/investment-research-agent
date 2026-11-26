/** Diagnostic-only retention. Business state, evidence and SDK sessions are never candidates. */
import {constants} from 'node:fs'
import {open,lstat,rename,unlink,readdir,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
const names=['prepare.log','sidecar.log','observations.jsonl','model-observations.jsonl'] as const
export type DiagnosticLog = typeof names[number]
const hash=/^[a-f0-9]{64}$/
async function regular(path:string) {
  try { const s=await lstat(path); if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw Error('Unsafe diagnostic file');return s }
  catch(e:any){if(e.code==='ENOENT')return undefined;throw e}
}
export class PluginLogs {
  private pending=Promise.resolve()
  private queued=0
  readonly stats={written:0,dropped:0,errors:0,rotations:0}
  constructor(private root:string,private limits={fileBytes:2*1024*1024,archives:3,entryBytes:64*1024,queueBytes:4*1024*1024}) {}
  append(name:DiagnosticLog,input:string|Buffer):Promise<void> {
    if(!names.includes(name))return Promise.reject(Error('Unknown diagnostic log'))
    let bytes=Buffer.from(input)
    if(bytes.length>this.limits.entryBytes){this.stats.dropped++;bytes=Buffer.from(JSON.stringify({kind:'diagnostic.omitted',bytes:bytes.length})+'\n')}
    if(this.queued+bytes.length>this.limits.queueBytes){this.stats.dropped++;return Promise.resolve()}
    this.queued+=bytes.length
    const work=this.pending.then(async()=>{
      const file=join(this.root,name),size=(await regular(file))?.size??0
      if(size+bytes.length>this.limits.fileBytes){
        // Validate all slots before renaming; never follow links or truncate a hard-linked file.
        for(let n=1;n<=this.limits.archives;n++)await regular(file+'.'+n)
        await unlink(file+'.'+this.limits.archives).catch((e:any)=>{if(e.code!=='ENOENT')throw e})
        for(let n=this.limits.archives-1;n>=1;n--)await rename(file+'.'+n,file+'.'+(n+1)).catch((e:any)=>{if(e.code!=='ENOENT')throw e})
        // Legacy oversized logs retain only their newest bounded tail, before rotation.
        if(size>this.limits.fileBytes){const f=await open(file,constants.O_RDWR|constants.O_NOFOLLOW);try{const state=await f.stat();if(!state.isFile()||state.nlink!==1)throw Error('Unsafe diagnostic handle');const b=Buffer.alloc(this.limits.fileBytes);await f.read(b,0,b.length,size-b.length);await f.truncate(0);await f.write(b,0,b.length,0)}finally{await f.close()}}
        await rename(file,file+'.1').catch((e:any)=>{if(e.code!=='ENOENT')throw e});this.stats.rotations++
      }
      const f=await open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_APPEND|constants.O_NOFOLLOW,0o600)
      try {const s=await f.stat();if(!s.isFile()||s.nlink!==1)throw Error('Unsafe diagnostic handle');await f.chmod(0o600);await f.writeFile(bytes);this.stats.written+=bytes.length}finally{await f.close()}
    }).catch(()=>{this.stats.errors++}).finally(()=>{this.queued-=bytes.length})
    this.pending=work;return work
  }
  async drain(){await this.pending}
}

/** Only called with the runtime owner lock, after successful activation and before worker startup. */
export async function retainEnvironments(root:string,current:string,now=Date.now()) {
  const result={removed:0,kept:0,skipped:0,reason:'complete'}
  if(!hash.test(current))throw Error('Invalid current environment')
  const protectedKeys=new Set([current])
  for(const name of ['active-release.json','previous-release.json']) {
    try {
      const file=join(root,name);if(!(await regular(file))) {if(name==='active-release.json')throw Error('missing active');continue}
      const value=JSON.parse(await readFile(file,'utf8'))
      if(!hash.test(value.environment)||!value.release?.id)throw Error('invalid release pointer')
      protectedKeys.add(value.environment)
    }catch{result.reason='release-pointer-unconfirmed';return result}
  }
  const directory=join(root,'environments')
  try {const s=await lstat(directory);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Unsafe environment directory')}catch(e:any){if(e.code==='ENOENT')return result;throw e}
  for(const entry of await readdir(directory,{withFileTypes:true})){
    if(!entry.isDirectory()||!hash.test(entry.name)){result.skipped++;continue}
    if(protectedKeys.has(entry.name)){result.kept++;continue}
    const path=join(directory,entry.name),marker=join(path,'complete.json')
    try {
      const s=await regular(marker);if(!s)throw Error('no marker')
      const value=JSON.parse(await readFile(marker,'utf8'))
      if(value.key!==entry.name||typeof value.identity!=='string'||!value.identity||!hash.test(value.requirements))throw Error('unknown marker')
      const entries=await readdir(path)
      if(!entries.includes('pyvenv.cfg')||entries.some(n=>!['bin','lib','lib64','include','Scripts','Lib','Include','share','etc','pyvenv.cfg','complete.json','.gitignore'].includes(n)))throw Error('unknown environment content')
      if(now-s.mtimeMs<=30*86400_000){result.kept++;continue}
      const latest=await lstat(path);if(!latest.isDirectory()||latest.isSymbolicLink())throw Error('changed environment')
      await rm(path,{recursive:true});result.removed++
    }catch{result.skipped++}
  }
  return result
}
