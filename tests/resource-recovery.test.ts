import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { bundledAssetPath } from '../distribution/bootstrap/assets.js'
import { downloadArtifact } from '../distribution/bootstrap/artifact.js'
import type { Release } from '../distribution/bootstrap/release.js'

function tar(files: Record<string, Buffer>, links: {name:string;source:string}[] = []) {
 const chunks: Buffer[]=[]
 for(const [name,data] of Object.entries(files)){
  const h=Buffer.alloc(512);h.write(name);h.write('0000600\0',100);h.write(data.length.toString(8).padStart(11,'0')+'\0',124);h.fill(32,148,156);h[156]=48
  h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148)
  chunks.push(h,data,Buffer.alloc((512-data.length%512)%512))
 }
 for(const link of links){
  const h=Buffer.alloc(512);h.write(link.name);h.write('0000600\0',100);h.write('00000000000\0',124);h.fill(32,148,156);h[156]=50;h.write(link.source,157,100)
  h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,'0')+'\0 ',148);chunks.push(h)
 }
 return gzipSync(Buffer.concat([...chunks,Buffer.alloc(1024)]))
}
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'huohuo-resource-recovery-'))
 const a=Buffer.from('pinned-runtime'),b=Buffer.from('pinned-wheels')
 const artifact=(raw:Buffer)=>({sha256:createHash('sha256').update(raw).digest('hex'),downloadBytes:raw.length,expandedBytes:100,bundled:true as const,url:'https://bundled.invalid/fixture'})
 const release={platform:{os:'win32',arch:'x64'},assetPackage:{name:'@pab-iprg/huohuo-assets-win32-x64',version:'1.0.0-preview.7'},runtime:artifact(a),pythonDependencies:artifact(b)} as unknown as Release
 const files={'package/package.json':Buffer.from(JSON.stringify(release.assetPackage)),['package/assets/'+release.runtime.sha256+'.tgz']:a,['package/assets/'+release.pythonDependencies.sha256+'.tgz']:b}
 return {root,release,a,b,files,entryURL:pathToFileURL(join(root,'entry/cli.js')).href}
}
test('资源包缺失时自动获取固定版本；并发请求只下载一次，后续离线复用',async()=>{
 const f=await fixture();let calls=0
 try{
  const fetcher=async(url:any)=>{calls++;assert.equal(String(url),'https://registry.npmjs.org/@pab-iprg/huohuo-assets-win32-x64/-/huohuo-assets-win32-x64-1.0.0-preview.7.tgz');return new Response(new Uint8Array(tar(f.files)))}
  const options={entryURL:f.entryURL,fetcher:fetcher as typeof fetch}
  const [a,b]=await Promise.all([bundledAssetPath(f.release,f.release.runtime,f.root,options),bundledAssetPath(f.release,f.release.pythonDependencies,f.root,options)])
  assert.deepEqual(await readFile(a),f.a);assert.deepEqual(await readFile(b),f.b);assert.equal(calls,1)
  await bundledAssetPath(f.release,f.release.runtime,f.root,{...options,fetcher:async()=>assert.fail('verified cache must not download')})
  assert.equal(calls,1)
  await writeFile(a,'corrupt')
  const repaired=await bundledAssetPath(f.release,f.release.runtime,f.root,options)
  assert.deepEqual(await readFile(repaired),f.a);assert.equal(calls,2)
 }finally{await rm(f.root,{recursive:true,force:true})}
})
test('优先复用 npm 随包文件，缺文件或版本不匹配才自动恢复',async()=>{
 const f=await fixture()
 try{
  const pkg=join(f.root,'entry/node_modules',f.release.assetPackage!.name);await mkdir(join(pkg,'assets'),{recursive:true})
  await writeFile(join(pkg,'package.json'),JSON.stringify(f.release.assetPackage))
  await writeFile(join(pkg,'assets',f.release.runtime.sha256+'.tgz'),f.a)
  const options={entryURL:f.entryURL,fetcher:(async()=>assert.fail('valid local artifact must not download')) as typeof fetch}
  assert.deepEqual(await readFile(await bundledAssetPath(f.release,f.release.runtime,f.root,options)),f.a)
  await writeFile(join(pkg,'package.json'),JSON.stringify({...f.release.assetPackage,version:'1.0.0-preview.99'}))
  const recovered=await bundledAssetPath(f.release,f.release.runtime,f.root,{...options,fetcher:async()=>new Response(new Uint8Array(tar(f.files)))})
  assert.deepEqual(await readFile(recovered),f.a)
 }finally{await rm(f.root,{recursive:true,force:true})}
})
test('错误身份、篡改内容、压缩包越界和过大响应不写入可用缓存',async()=>{
 const f=await fixture()
 try{
  const cases=[{...f.files,'package/package.json':Buffer.from('{}')},{...f.files,['package/assets/'+f.release.runtime.sha256+'.tgz']:Buffer.from('bad')},{...f.files,'../escape':Buffer.from('bad')},{...f.files,'package/unexpected.js':Buffer.from('bad')}]
  for(const files of cases)await assert.rejects(bundledAssetPath(f.release,f.release.runtime,f.root,{entryURL:f.entryURL,fetcher:async()=>new Response(new Uint8Array(tar(files)))}),/校验|资源|越界/)
  await assert.rejects(bundledAssetPath(f.release,f.release.runtime,f.root,{entryURL:f.entryURL,fetcher:async()=>new Response(new Uint8Array(tar(f.files,[{name:'package/assets/link',source:f.release.runtime.sha256+'.tgz'}])))}),/资源/)
  await assert.rejects(bundledAssetPath(f.release,f.release.runtime,f.root,{entryURL:f.entryURL,fetcher:async()=>new Response(new Uint8Array(400_000))}),/资源/)
  assert.equal(await readFile(join(f.root,'escape')).then(()=>true,()=>false),false)
  assert.deepEqual(await readFile(await bundledAssetPath(f.release,f.release.runtime,f.root,{entryURL:f.entryURL,fetcher:async()=>new Response(new Uint8Array(tar(f.files)))})),f.a)
 }finally{await rm(f.root,{recursive:true,force:true})}
})
test('网络或尚未发布的资源给出可重跑同一命令的提示，不要求修改npm参数',async()=>{
 const f=await fixture()
 try{
  await assert.rejects(bundledAssetPath(f.release,f.release.runtime,f.root,{entryURL:f.entryURL,fetcher:async()=>new Response(null,{status:404})}),e=>{assert.match(String(e),/重新运行|重试/);assert.doesNotMatch(String(e),/include=optional|修改.*registry/);return true})
 }finally{await rm(f.root,{recursive:true,force:true})}
})

test('连续资源恢复不被上层45秒等待响应计时误取消',async t=>{
 const f=await fixture()
 try{
  t.mock.timers.enable({apis:['setTimeout']})
  await downloadArtifact(f.release.runtime,join(f.root,'download.tgz'),async(_url,options)=>{
   t.mock.timers.tick(46_000)
   assert.equal(options?.signal?.aborted,false)
   return new Response(new Uint8Array(f.a))
  })
  assert.deepEqual(await readFile(join(f.root,'download.tgz')),f.a)
 }finally{t.mock.timers.reset();await rm(f.root,{recursive:true,force:true})}
})
