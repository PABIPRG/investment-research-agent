import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isolatedEnvironment, prepare, run } from '../scripts/local-plugin-entry.mjs'
const base = process.platform === 'darwin' ? '/private/tmp' : tmpdir()
async function fixture(t) {
  const kit = await mkdtemp(join(base, 'huohuo-kit-test-'))
  t.after(() => rm(kit, { recursive: true, force: true }))
  const root = kit + '-consumer'
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = {}
  for (const name of ['candidate.tgz', 'controlled-model.mjs', 'controlled-sidecar.py', 'entry.mjs']) {
    await writeFile(join(kit, name), name)
    files[name] = createHash('sha256').update(name).digest('hex')
  }
  await writeFile(join(kit, 'manifest.json'), JSON.stringify({ format: 1, controlled: true, files }))
  return { kit, root, options: { port: 19301 } }
}
test('host subprocess environment excludes inherited model and package credentials', () => {
  process.env.HUOHUO_TEST_SECRET = 'not-forwarded'
  try {
    const env = isolatedEnvironment('/private/tmp/huohuo-unit', { port: 19301 })
    assert.equal(env.HUOHUO_TEST_SECRET, undefined)
    assert.equal(env.HOME, '/private/tmp/huohuo-unit/home')
    assert.equal(env.NPM_CONFIG_REGISTRY, 'https://registry.npmjs.org')
    assert.equal(env.HUOHUO_PLUGIN_MANAGED_PYTHON, '1')
  } finally { delete process.env.HUOHUO_TEST_SECRET }
})
test('tampered candidate is rejected before creating consumer directory', async t => {
  const f = await fixture(t)
  await writeFile(join(f.kit, 'candidate.tgz'), 'tampered')
  await assert.rejects(prepare(f.root, f.options, f.kit), /校验失败/)
  await assert.rejects(readFile(join(f.root, 'acceptance.json')), { code: 'ENOENT' })
})
test('existing unrelated directory cannot be taken over; same owned configuration preserves business files', async t => {
  const f = await fixture(t)
  await mkdir(f.root)
  await writeFile(join(f.root, 'business'), 'retained')
  await assert.rejects(prepare(f.root, f.options, f.kit), /不会覆盖/)
  assert.equal(await readFile(join(f.root, 'business'), 'utf8'), 'retained')
  await rm(f.root, { recursive: true })
  await prepare(f.root, f.options, f.kit)
  await writeFile(join(f.root, 'business'), 'retained')
  await prepare(f.root, f.options, f.kit)
  assert.equal(await readFile(join(f.root, 'business'), 'utf8'), 'retained')
  await assert.rejects(prepare(f.root, { port: 19302 }, f.kit), /不会覆盖/)
  assert.match(await readFile(join(f.root, 'controlled.patch.yml'), 'utf8'), /llm-pi-ai\n  disabled: true/)
})
test('failed or interrupted installation command cannot continue to plugin installation', async t => {
  const f = await fixture(t)
  await assert.rejects(run(process.execPath, ['-e', 'process.exit(7)'], f.kit, isolatedEnvironment(f.root, f.options)), /7/)
  await assert.rejects(run(process.execPath, ['-e', 'process.kill(process.pid,"SIGINT")'], f.kit, isolatedEnvironment(f.root, f.options)), /SIGINT/)
})

test('退役连接式验收入口拒绝启动并给出单插件流程',async t=>{
 const cwd=await mkdtemp(join(tmpdir(),'huohuo-retired-uat-'))
 t.after(()=>rm(cwd,{recursive:true,force:true}))
 const script=fileURLToPath(new URL('../scripts/serve-dsh-plugin-uat.mjs',import.meta.url))
 await assert.rejects(promisify(execFile)(process.execPath,[script,'--audit'],{cwd,timeout:5000}),error=>{
  assert.equal(error.code,1)
  assert.match(error.stderr,/连接式验收入口已停用/)
  assert.match(error.stderr,/单插件本地组合验证/)
  return true
 })
 assert.deepEqual(await (await import('node:fs/promises')).readdir(cwd),[])
})
