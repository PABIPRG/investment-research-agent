import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { checkArtifact, checkSource, ensureRelease, packageName, releaseBody, validateVersion } from '../scripts/create-github-release.mjs'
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
  for (const bad of ['0.1.0', '0.1.0-preview.01', '$(command)', '../version']) assert.throws(() => validateVersion(bad))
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
  let release = existing, tagSha = existing?.draft ? undefined : existing ? source : undefined
  const io = {
    tagCommit: async () => tagSha,
    findRelease: async () => release,
    createDraft: async value => {calls.push(['draft',value.source]); release={draft:true,target_commitish:source,assets:[],html_url:'https://example.test/release'}},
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
})
test('workflow gates GitHub Release after latest promotion and final npm verification, with scoped permissions', async () => {
  const yaml=await readFile(new URL('../.github/workflows/publish-npm.yml',import.meta.url),'utf8')
  const job=yaml.split('\n  github-release:')[1]
  assert.ok(job)
  for(const value of ['inputs.promote_latest', "needs.promote.result == 'success'", "needs.verify.result == 'success'", 'contents: write', 'actions: read', 'fetch-depth: 0', 'node scripts/create-github-release.mjs']) assert.ok(job.includes(value),value)
  assert.equal((yaml.match(/group: huohuo-npm-preview/g)||[]).length,1)
  assert.ok(!job.includes('id-token: write'))
  assert.ok(yaml.indexOf('concurrency:') < yaml.indexOf('jobs:'))
})
