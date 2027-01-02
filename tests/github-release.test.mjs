import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { checkArtifact, checkSource, ensureRelease, packageName, releaseBody, releaseIO, validateVersion } from '../scripts/create-github-release.mjs'
const version = '0.1.0-preview.22', source = 'a'.repeat(40), repository = 'owner/repo'
const bytes = Buffer.from('exact npm tarball fixture')
const sha256 = createHash('sha256').update(bytes).digest('hex')
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const filename = `pab-iprg-huohuo-dsh-${version}-${sha256.slice(0,12)}.tgz`
const manifest = { name: packageName, version, engines: { node: '^24.8.0 || ^26.0.0', dsh: '0.2.1-rc.2' } }
const metadata = { ...manifest, dist: { integrity } }
const artifact = () => ({ bytes, version, sums: `${sha256}  ${filename}\n`, manifest, metadata })
test('release attachment must be the same exact version and bytes as npm and the build artifact', () => {
  assert.deepEqual(checkArtifact(artifact()), { filename, sha256 })
  assert.throws(() => checkArtifact({ ...artifact(), bytes: Buffer.from('rebuilt') }), /SHA256SUMS/)
  assert.throws(() => checkArtifact({ ...artifact(), metadata: {...metadata, dist:{integrity:'sha512-other'}} }), /npm 原包摘要/)
  assert.throws(() => checkArtifact({ ...artifact(), manifest: {...manifest, version:'0.1.0-preview.1'} }), /身份/)
  assert.throws(() => checkArtifact({ ...artifact(), sums:`${sha256}  ../../package.tgz\n` }), /SHA256SUMS/)
  assert.throws(() => checkArtifact({ ...artifact(), sums:artifact().sums.replace(version,'0.1.0') }), /文件名/)
  validateVersion('0.1.0')
  for (const bad of ['0.01.0', '0.1.0-preview.01', '$(command)', '../version']) assert.throws(() => validateVersion(bad))
})
test('source comes from the original main publishing run, never the later promotion commit or a fork', () => {
  const run = {event:'workflow_dispatch',head_branch:'main',path:'.github/workflows/publish-npm.yml',head_sha:source,
    repository:{full_name:repository},head_repository:{full_name:repository}}
  assert.equal(checkSource(run, repository), source)
  for (const patch of [{event:'pull_request'}, {head_branch:'feature'}, {head_sha:'main'},
    {path:'.github/workflows/other.yml'}, {head_repository:{full_name:'fork/repo'}}])
    assert.throws(() => checkSource({...run,...patch}, repository), /原始发布/)
})
function fixture(existing) {
  const calls = []
  let release = existing && {id:42, tag_name:`huohuo-dsh-v${version}`, ...existing}, tagSha = existing?.draft ? undefined : existing ? source : undefined
  const io = {
    sleep: async () => {},
    log: () => {},
    tagCommit: async () => tagSha,
    findRelease: async () => release && {...release},
    getRelease: async (repo, id) => {assert.equal(repo,repository);assert.equal(id,42);return {...release}},
    createDraft: async value => {calls.push(['draft',value.source]); release={id:42,tag_name:value.tag,draft:true,target_commitish:source,assets:[],html_url:'https://example.test/release'};return {...release}},
    ensureAssets: async () => {calls.push(['assets'])},
    markLatest: async () => {calls.push(['latest'])},
    publish: async () => {calls.push(['publish']); release.draft=false;release.prerelease=false;tagSha=source},
  }
  return { calls, io, changeTag: value => {tagSha=value} }
}
const options = { repository,tag:`huohuo-dsh-v${version}`,source,title:'火火默认安装版',notesFile:'notes.md',files:['package.tgz','SHA256SUMS'] }
test('publish only after draft and verified assets; repeat does not overwrite published notes or artifacts', async () => {
  const f=fixture()
  assert.equal(await ensureRelease(options,f.io), 'https://example.test/release')
  assert.deepEqual(f.calls.map(x=>x[0]),['draft','assets','publish'])
  await ensureRelease(options,f.io)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft','assets','publish','assets','latest'])
})
const httpError = status => Object.assign(new Error(`request failed (HTTP ${status})`), {stderr:`gh: request failed (HTTP ${status})`})
test('a change of default version during asset upload stops a stale publication', async () => {
  const f = fixture()
  f.io.beforePublish = async () => { throw Error('latest changed') }
  await assert.rejects(ensureRelease(options, f.io), /latest changed/)
  assert.deepEqual(f.calls.map(x => x[0]), ['draft', 'assets'])
})
test('new draft uses its returned ID even when the release list never shows it', async () => {
  const f=fixture();let lists=0
  f.io.findRelease=async()=>{lists++;return undefined}
  assert.equal(await ensureRelease(options,f.io),'https://example.test/release')
  assert.equal(lists,1)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft','assets','publish'])
})
test('ID read retries transient failures, but never repeats draft creation', async () => {
  const f=fixture(), get=f.io.getRelease;let reads=0
  f.io.getRelease=async(...args)=>{if(++reads<=2)throw httpError(reads===1?404:503);return get(...args)}
  await ensureRelease(options,f.io)
  assert.ok(reads>=3)
  assert.equal(f.calls.filter(x=>x[0]==='draft').length,1)
})
test('exhausted reads identify the draft and stop before assets or publication', async () => {
  const f=fixture();let reads=0
  f.io.getRelease=async()=>{reads++;throw httpError(404)}
  await assert.rejects(ensureRelease(options,f.io),/Release 42.*HTTP 404/)
  assert.equal(reads,4)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft'])
})
test('authorization failures are not retried or mistaken for an absent draft', async () => {
  const f=fixture();let reads=0
  f.io.getRelease=async()=>{reads++;throw httpError(403)}
  await assert.rejects(ensureRelease(options,f.io),/HTTP 403/)
  assert.equal(reads,1)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft'])
})
test('lost creation response reconciles the existing draft without another POST', async () => {
  const f=fixture(), create=f.io.createDraft
  f.io.createDraft=async value=>{await create(value);throw httpError(502)}
  await ensureRelease(options,f.io)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft','assets','publish'])
})
test('gh transport failures reconcile creation without logging or retrying the write', async () => {
  const f=fixture(),create=f.io.createDraft
  f.io.createDraft=async value=>{
    await create(value)
    throw Object.assign(new Error('gh failed'),{code:1,stderr:'Post: unexpected EOF'})
  }
  await ensureRelease(options,f.io)
  assert.equal(f.calls.filter(x=>x[0]==='draft').length,1)
})
test('unknown creation result stops after bounded discovery instead of creating again', async () => {
  const f=fixture();let creates=0,lists=0
  f.io.findRelease=async()=>{lists++;return undefined}
  f.io.createDraft=async()=>{creates++;throw httpError(502)}
  await assert.rejects(ensureRelease(options,f.io),/创建结果未知/)
  assert.equal(creates,1);assert.equal(lists,5)
  assert.equal(f.calls.length,0)
})
test('a response for another release or source is rejected before uploading', async () => {
  for(const patch of [{id:99},{tag_name:'other'},{target_commitish:'b'.repeat(40)}]) {
    const f=fixture(),get=f.io.getRelease
    f.io.getRelease=async(...args)=>({...await get(...args),...patch})
    await assert.rejects(ensureRelease(options,f.io),/身份|目标提交/)
    assert.deepEqual(f.calls.map(x=>x[0]),['draft'])
  }
})
test('a lost publish response can be resumed without republishing or recreating', async () => {
  const f=fixture(),publish=f.io.publish
  f.io.publish=async(...args)=>{await publish(...args);throw httpError(502)}
  await assert.rejects(ensureRelease(options,f.io),/HTTP 502/)
  await ensureRelease(options,f.io)
  assert.deepEqual(f.calls.map(x=>x[0]),['draft','assets','publish','assets','latest'])
})
test('final verification tolerates delayed publication and tag visibility', async () => {
  const f=fixture(), get=f.io.getRelease, publish=f.io.publish;let afterPublish=false,reads=0
  f.io.publish=async(...args)=>{await publish(...args);afterPublish=true;f.changeTag(undefined)}
  f.io.getRelease=async(...args)=>{
    const release=await get(...args)
    if(afterPublish && ++reads===1)return {...release,draft:true}
    if(afterPublish)f.changeTag(source)
    return release
  }
  await ensureRelease(options,f.io)
  assert.equal(reads,2)
})
test('a final read failure resumes through the same published release', async () => {
  const f=fixture(),get=f.io.getRelease,publish=f.io.publish;let fail=false
  f.io.publish=async(...args)=>{await publish(...args);fail=true}
  f.io.getRelease=async(...args)=>{if(fail)throw httpError(503);return get(...args)}
  await assert.rejects(ensureRelease(options,f.io),/最终回读.*HTTP 503/)
  fail=false
  await ensureRelease(options,f.io)
  assert.equal(f.calls.filter(x=>x[0]==='draft').length,1)
  assert.equal(f.calls.filter(x=>x[0]==='publish').length,1)
})

// Exercise the real adapter with a stateful fake gh API, including separate list,
// POST and ID reads. No GitHub credentials, network or external writes are used.
async function adapterFixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'huohuo-release-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const files=[join(dir,'plugin.tgz'),join(dir,'SHA256SUMS')],notesFile=join(dir,'notes.md')
  await writeFile(files[0],Buffer.from([0,255,128,10,13]))
  await writeFile(files[1],'fixture checksum\n')
  await writeFile(notesFile,'中文说明\n保留换行')
  const state={release:undefined,tag:undefined,assets:[],calls:[],hideList:false,loseUpload:false,corruptDownload:false}
  const run=async(bin,args,opts)=>{
    assert.equal(bin,'gh');assert.equal(args[0],'api')
    const endpoint=args.find(arg=>arg.startsWith('repos/')||arg.startsWith('https://uploads.github.com/'))
    assert.ok(endpoint,`Unexpected arguments: ${args}`)
    const method=args.includes('--method')?args[args.indexOf('--method')+1]:'GET'
    state.calls.push({method,endpoint})
    if(endpoint===`repos/${repository}/releases?per_page=100`) {
      assert.ok(args.includes('--paginate'));assert.ok(args.includes('--slurp'))
      return JSON.stringify([state.hideList||!state.release?[]:[state.release]])
    }
    if(endpoint===`repos/${repository}/releases`&&method==='POST') {
      for(const field of [`tag_name=${options.tag}`,`target_commitish=${source}`,'draft=true',`body=@${notesFile}`])assert.ok(args.includes(field))
      assert.equal(await readFile(notesFile,'utf8'),'中文说明\n保留换行')
      state.release={id:42,tag_name:options.tag,target_commitish:source,draft:true,prerelease:false,html_url:'https://example.test/release'}
      return JSON.stringify(state.release)
    }
    if(endpoint===`repos/${repository}/releases/42`) {
      assert.ok(state.release)
      if(method==='PATCH') {
        assert.ok(args.includes('make_latest=true'))
        if(args.includes('draft=false')) {
          assert.ok(args.includes('prerelease=false'));assert.equal(state.assets.length,2)
          state.release.draft=false;state.tag=source
        }
      } else assert.equal(method,'GET')
      return JSON.stringify(state.release)
    }
    if(endpoint===`repos/${repository}/releases/42/assets?per_page=100`) {
      assert.equal(method,'GET');assert.ok(args.includes('--paginate'))
      return JSON.stringify([state.assets.map(({bytes,...metadata})=>metadata)])
    }
    if(endpoint.startsWith(`https://uploads.github.com/repos/${repository}/releases/42/assets?`)) {
      assert.equal(method,'POST');assert.ok(args.includes('Content-Type: application/octet-stream'))
      const file=args[args.indexOf('--input')+1],name=new URL(endpoint).searchParams.get('name')
      assert.equal(name,basename(file));assert.ok(!state.assets.some(a=>a.name===name))
      if(state.failBeforeUpload&&state.assets.length===1)throw httpError(503)
      const asset={id:100+state.assets.length,name,state:'uploaded',bytes:await readFile(file)}
      state.assets.push(asset)
      if(state.loseUpload&&state.assets.length===2)throw httpError(502)
      return JSON.stringify(asset)
    }
    const asset=state.assets.find(a=>endpoint===`repos/${repository}/releases/assets/${a.id}`)
    assert.ok(asset,`Unexpected endpoint: ${endpoint}`)
    assert.equal(method,'GET');assert.equal(opts.encoding,'buffer');assert.ok(args.includes('Accept: application/octet-stream'))
    return state.corruptDownload?Buffer.from('wrong'):asset.bytes
  }
  const io=releaseIO(run)
  io.tagCommit=async()=>state.tag;io.sleep=async()=>{};io.log=()=>{}
  return {state,io,options:{...options,files,notesFile}}
}
test('REST adapter publishes by returned ID and verifies uploaded binary bytes without rediscovering the draft', async t=>{
  const f=await adapterFixture(t);f.state.hideList=true
  await ensureRelease(f.options,f.io)
  assert.equal(f.state.release.draft,false)
  assert.equal(f.state.calls.filter(c=>c.endpoint.endsWith('/releases?per_page=100')).length,1)
  assert.equal(f.state.calls.filter(c=>c.method==='POST').length,3)
  assert.equal(f.state.calls.filter(c=>c.method==='PATCH').length,1)
})
test('REST adapter resumes a partially uploaded draft after a lost upload response without overwriting assets', async t=>{
  const f=await adapterFixture(t);f.state.loseUpload=true
  await assert.rejects(ensureRelease(f.options,f.io),/Release 42.*HTTP 502/)
  assert.equal(f.state.release.draft,true)
  assert.equal(f.state.calls.filter(c=>c.method==='PATCH').length,0)
  f.state.loseUpload=false
  await ensureRelease(f.options,f.io)
  assert.equal(f.state.calls.filter(c=>c.method==='POST').length,3)
  assert.equal(f.state.release.draft,false)
  await ensureRelease(f.options,f.io)
  assert.equal(f.state.calls.filter(c=>c.method==='POST').length,3)
})
test('REST adapter resumes a draft with only one attachment and uploads only the missing file', async t=>{
  const f=await adapterFixture(t);f.state.failBeforeUpload=true
  await assert.rejects(ensureRelease(f.options,f.io),/HTTP 503/)
  assert.equal(f.state.assets.length,1)
  assert.equal(f.state.release.draft,true)
  f.state.failBeforeUpload=false
  await ensureRelease(f.options,f.io)
  assert.equal(f.state.assets.length,2)
  assert.equal(f.state.calls.filter(c=>c.method==='POST'&&c.endpoint.includes('name=plugin.tgz')).length,1)
  assert.equal(f.state.release.draft,false)
})
test('REST adapter refuses mismatched attachment bytes before publication', async t=>{
  const f=await adapterFixture(t);f.state.corruptDownload=true
  await assert.rejects(ensureRelease(f.options,f.io),/附件.*内容不同/)
  assert.equal(f.state.release.draft,true)
  assert.equal(f.state.calls.filter(c=>c.method==='PATCH').length,0)
})
test('REST adapter does not repair missing assets on an already public release', async t=>{
  const f=await adapterFixture(t)
  await ensureRelease(f.options,f.io)
  f.state.assets.pop();const before=f.state.calls.length
  await assert.rejects(ensureRelease(f.options,f.io),/已公开 Release 缺少附件/)
  assert.ok(f.state.calls.slice(before).every(c=>c.method==='GET'))
})
test('REST adapter refuses unfinished assets instead of deleting or replacing them', async t=>{
  const f=await adapterFixture(t);f.state.loseUpload=true
  await assert.rejects(ensureRelease(f.options,f.io),/HTTP 502/)
  f.state.assets[1].state='starter';const before=f.state.calls.length
  await assert.rejects(ensureRelease(f.options,f.io),/未上传完成/)
  assert.ok(f.state.calls.slice(before).every(c=>c.method==='GET'))
})
test('REST adapter rejects duplicate releases for a tag instead of selecting one', async()=>{
  const io=releaseIO(async()=>JSON.stringify([[{tag_name:options.tag,id:1},{tag_name:options.tag,id:2}]]))
  await assert.rejects(io.findRelease(repository,options.tag),/多个 Release/)
})
test('retry resumes a matching draft and stops on tag, source or attachment mismatch', async () => {
  const draft={draft:true,target_commitish:source,html_url:'https://example.test/release'}
  const resume=fixture({...draft});await ensureRelease(options,resume.io)
  assert.deepEqual(resume.calls.map(x=>x[0]),['assets','publish'])
  const badTag=fixture();badTag.changeTag('b'.repeat(40))
  await assert.rejects(ensureRelease(options,badTag.io),/覆盖标签/)
  assert.equal(badTag.calls.length,0)
  const badSource=fixture({...draft,target_commitish:'main'})
  await assert.rejects(ensureRelease(options,badSource.io),/目标提交/)
  const badAsset=fixture({...draft});badAsset.io.ensureAssets=async()=>{throw Error('附件不同')}
  await assert.rejects(ensureRelease(options,badAsset.io),/附件不同/)
  assert.equal(badAsset.calls.length,0)
})
test('notes map actual assets to installation and explicitly preserve preview and verification limits', () => {
  const body=releaseBody({version,filename,sha256,source,repository,runId:42,manifest,changes:'自动准备对话工作区。'})
  assert.ok(body.includes('^24.8.0 &#124;&#124; ^26.0.0'))
  assert.ok(!body.includes('^24.8.0 || ^26.0.0'))
  for(const text of [filename,sha256,source,'自动准备对话工作区','SHA256SUMS','Source code','不是独立桌面程序','版本号保留 preview','不代表新的各平台原生安装',`${packageName}@${version}`]) assert.ok(body.includes(text),text)
  assert.ok(body.includes(`dsh plugin --profile web add ${packageName}@${version}`))
  assert.ok(!body.includes('npx '))
})
test('release notes distinguish open DSH admission from legacy package limits', () => {
  const body = dsh => releaseBody({ version, filename, sha256, source, repository, runId: 42,
    manifest: { ...manifest, engines: { ...manifest.engines, dsh } } })
  assert.ok(body('*').includes('DSH 不限版本号，需提供火火所用的接口'))
  assert.ok(body('0.2.1-rc.2').includes('DSH 0.2.1-rc.2'))
})
test('a release with setup installs its own version and keeps updates in the original profile', () => {
  const body = releaseBody({ version,filename,sha256,source,repository,runId:42,
    manifest:{...manifest, bin:{'huohuo-dsh':'setup.js'}} })
  for (const text of [`npx ${packageName}@${version} setup`, 'dsh huohuo', 'dsh web',
    `dsh plugin --profile huohuo add ${packageName}@${version}`, '不迁移']) assert.ok(body.includes(text),text)
  assert.ok(!body.includes('npx '+packageName+'@latest'))
})
test('only artifacts advertising migration explain the old Web switch and pin the exact version', () => {
  const build = { ...manifest, bin: { 'huohuo-dsh': 'setup.js' } }
  const body = extra => releaseBody({ version, filename, sha256, source, repository, runId:42,
    manifest: { ...build, ...extra } })
  const command = `npx ${packageName}@${version} migrate`
  assert.ok(!body({}).includes(command))
  assert.ok(body({huohuo:{profileMigration:1}}).includes(command))
})
test('formal release and local rehearsal use different claims and pin commands to the actual manifest', () => {
  const input={version:'0.1.0',source,filename,repository,sha256,runId:42,manifest:{...manifest,version:'0.1.0',bin:{'huohuo-dsh':'setup.js'}}}
  const published=releaseBody(input), dry=releaseBody({...input,dryRun:true})
  assert.match(published,/默认安装版/)
  assert.doesNotMatch(published,/保留 preview/)
  assert.match(dry,/发布演练/)
  assert.doesNotMatch(dry,/已设为默认|已核对 npm 精确版本/)
  assert.match(published,/huohuo-dsh@0\.1\.0 setup/)
})
test('manual release keeps a read-only default and isolates model, npm and README permissions', async () => {
  const yaml=await readFile(new URL('../.github/workflows/publish-npm.yml',import.meta.url),'utf8')
  const { operations } = await import('../scripts/release-plan.mjs')
  const jobs = Object.fromEntries([...yaml.matchAll(/^  ([a-z-]+):\n(    name:[\s\S]*?)(?=^  [a-z-]+:|$(?![\s\S]))/gm)].map(m=>[m[1],m[2]]))
  assert.match(yaml,/type: choice/)
  assert.ok(yaml.includes('default: '+operations.dry))
  for(const name of Object.values(operations)) assert.ok(yaml.includes('- '+name))
  assert.doesNotMatch(yaml,/type: boolean|inputs\.(?:promote_latest|sync_next|publish)\b/)
  assert.equal((yaml.match(/group: huohuo-npm-preview/g)||[]).length,1)
  assert.ok(yaml.indexOf('concurrency:') < yaml.indexOf('jobs:'))
  assert.match(jobs.build,/rehearse-release.mjs/)
  assert.match(jobs.plan,/steps\.plan\.outputs\.mode == 'dry'/)
  assert.match(jobs.plan,/RELEASE_MODE: dry/)
  assert.match(jobs.plan,/RELEASE_SOURCE: \$\{\{ github\.sha \}\}/)
  assert.match(jobs.plan,/create-github-release\.mjs facts/)
  assert.match(jobs.plan,/&model[\s\S]*steps\.facts\.outputs\.status == 'ready'[\s\S]*node scripts\/release-notes\.mjs/)
  assert.match(jobs.verify,/\*model/)
  assert.match(jobs.verify,/outputs\.formal == 'true'/)
  assert.match(jobs.build,/RELEASE_DRAFT: \$\{\{ needs\.plan\.outputs\.draft \}\}/)
  assert.match(jobs.build,/RELEASE_EVIDENCE: \$\{\{ needs\.plan\.outputs\.evidence \}\}/)
  assert.match(jobs.build,/RELEASE_MODEL_STATUS: \$\{\{ needs\.plan\.outputs\.modelStatus \}\}/)
  assert.match(jobs.plan,/modelAttempts: \$\{\{ steps\.model\.outputs\.attempts \}\}/)
  assert.match(jobs.build,/RELEASE_MODEL_ATTEMPTS: \$\{\{ needs\.plan\.outputs\.modelAttempts \}\}/)
  assert.match(jobs['github-release'],/RELEASE_EVIDENCE: \$\{\{ needs\.verify\.outputs\.evidence \}\}/)
  assert.doesNotMatch(jobs.build,/secrets\.|GH_TOKEN|id-token: write|不调用模型/)
  assert.match(jobs.publish,/outputs.publish == 'true'/)
  assert.match(jobs['verify-package'],/check-source/)
  assert.match(jobs.promote,/verify-package/)
  assert.match(jobs.verify,/needs.promote.result == 'success'/)
  assert.match(jobs['github-release'],/needs.verify.result == 'success'/)
  assert.match(jobs['github-release'],/outputs.formal == 'true'/)
  assert.match(jobs.readme,/needs.github-release.result == 'success'/)
  const withValue=text=>Object.keys(jobs).filter(k=>jobs[k].includes(text))
  assert.deepEqual(withValue('id-token: write'),['publish','promote'])
  assert.deepEqual(withValue('contents: write'),['github-release','readme'])
  assert.deepEqual(withValue('pull-requests: write'),['readme'])
  assert.deepEqual(withValue('secrets.RELEASE_AI_KEY'),['plan'])
  assert.deepEqual(withValue('*model'),['verify'])
  for (const id of ['plan','verify']) assert.doesNotMatch(jobs[id], /: write|npm ci|npm run build/)
  assert.equal((yaml.match(/id-token: write/g)||[]).length,2)
})

test('only releases carrying the preflight command recommend update, pinned to the actual package', () => {
  const build = { ...manifest, bin: { 'huohuo-dsh': 'setup.js' } }
  const body = profileUpdate => releaseBody({ version, filename, sha256, source, repository, runId: 42,
    manifest: { ...build, huohuo: { profileUpdate, profileMigration: 1 } } })
  const command = `npx ${packageName}@${version} update`
  assert.ok(!body(undefined).includes(command))
  assert.ok(body(1).includes(command))
  assert.ok(!body(1).includes('dsh plugin --profile huohuo add'))
  assert.ok(body(1).includes(`npx ${packageName}@${version} migrate`))
  assert.ok(body(1).includes(`npx ${packageName}@${version} setup`))
})
