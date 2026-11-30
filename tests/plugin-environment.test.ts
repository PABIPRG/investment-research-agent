import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareEnvironment, componentRelease, activateComponents, checkComponentCompatibility, dependencyCountRunner, type ComponentRelease } from '../distribution/plugin-environment.js'
import { downloadArtifact } from '../distribution/bootstrap/artifact.js'
const digest = (data: string) => createHash('sha256').update(data).digest('hex')
async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-plugin-env-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = join(root, 'package'); await mkdir(pkg)
  await writeFile(join(pkg, 'requirements.lock'), 'fixture==1.0 --hash=sha256:' + '0'.repeat(64))
  await writeFile(join(pkg, 'build-requirements.lock'), 'build-locked')
  const commands: string[][] = []
  const command = async (_command: string, args: string[]) => { commands.push(args); if (args[1] === 'venv') await mkdir(args[2], { recursive: true }) }
  return { root, pkg, commands, options: { root, packageDirectory: pkg, signal: new AbortController().signal,
    progress: async () => {}, disk: async () => {}, discover: async () => ({ executable: '/fixture/python', version: '3.13.9', checked: [] }), command } }
}
test('failed dependency preparation cannot activate; retry preserves existing business data and completed environment', async t => {
  const f = await fixture(t)
  await writeFile(join(f.root, 'business.sqlite3'), 'authoritative-data')
  await mkdir(join(f.root, 'environments/previous'), { recursive: true }); await writeFile(join(f.root, 'environments/previous/complete.json'), 'previous')
  let fail = true
  const command = async (cmd: string, args: string[]) => { await f.options.command(cmd, args); if (fail && args.includes('install')) throw Error('dependency download interrupted') }
  await assert.rejects(prepareEnvironment({ ...f.options, command }), /interrupted/)
  const entries = await readdir(join(f.root, 'environments')); const candidate = entries.find(x => x !== 'previous')!
  await assert.rejects(readFile(join(f.root, 'environments', candidate, 'complete.json')), /ENOENT/)
  fail = false
  const ready = await prepareEnvironment({ ...f.options, command })
  assert.ok(JSON.parse(await readFile(join(f.root, 'environments', ready.environment, 'complete.json'), 'utf8')).key)
  assert.equal(await readFile(join(f.root, 'business.sqlite3'), 'utf8'), 'authoritative-data')
  assert.equal(await readFile(join(f.root, 'environments/previous/complete.json'), 'utf8'), 'previous')
  assert.ok(f.commands.filter(args => args.includes('install')).every(args => args.includes('--require-hashes')))
})
test('completed environment is probed and reused without reinstalling', async t => {
  const f = await fixture(t); await prepareEnvironment(f.options); f.commands.length = 0
  await prepareEnvironment(f.options)
  assert.equal(f.commands.some(args => args.includes('install')), false)
  assert.ok(f.commands.some(args => args.includes('check')))
  assert.ok(f.commands.some(args => args[0] === '-c'))
})
test('preparation publishes the dependency count before the first install', async t => {
  const f = await fixture(t)
  const events: unknown[] = []
  await prepareEnvironment({ ...f.options, progress: async value => { events.push(value) }, command: async (cmd, args, onStdout?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (onStdout) { onStdout('2'); onStdout('\n') }
    if (args.includes('install')) events.push('install')
  } })
  assert.deepEqual(events.slice(2, 5), [
    { stage: '下载并校验业务依赖', dependencyCount: 2 }, 'install', 'install',
  ])
})
test('dependency count excludes matching and inactive pins and combines both locks', async t => {
  const f = await fixture(t)
  const site = join(f.root, 'site-packages')
  await mkdir(site)
  for (const [name, version] of [['build_ready', '1.0.0'], ['runtime_old', '1.0']]) {
    const dir = join(site, `${name}-${version}.dist-info`)
    await mkdir(dir)
    await writeFile(join(dir, 'METADATA'), `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`)
  }
  const build = join(f.pkg, 'build-requirements.lock')
  const runtime = join(f.pkg, 'requirements.lock')
  const hash = `--hash=sha256:${'0'.repeat(64)}`
  await writeFile(build, `build-ready==1.0 \\\n    ${hash}\nruntime.new==1.0 ${hash}\n`)
  await writeFile(runtime, `runtime-old==2.0 ${hash}\nruntime_new==1.0 ${hash}\nunused==1.0 ; python_version < '3' ${hash}\n`)
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', dependencyCountRunner, build, runtime], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: site },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), '2')
})
test('a failed count does not stop installation, but cancellation during the count does', async t => {
  const f = await fixture(t)
  const abort = new AbortController()
  const events: unknown[] = []
  await prepareEnvironment({ ...f.options, progress: async value => { events.push(value) }, command: async (cmd, args, onStdout) => {
    if (onStdout) { onStdout('2\n'); throw Error('count unavailable') }
    await f.options.command(cmd, args)
  } })
  assert.deepEqual(events[2], { stage: '下载并校验业务依赖', dependencyCount: undefined })

  const cancelled = await fixture(t)
  await assert.rejects(prepareEnvironment({ ...cancelled.options, signal: abort.signal, command: async (cmd, args, onStdout) => {
    if (onStdout) abort.abort()
    await cancelled.options.command(cmd, args)
  } }), { name: 'AbortError' })
  assert.equal(cancelled.commands.some(args => args.includes('install')), false)
})
test('broken completed environment is quarantined before repair', async t => {
  const f = await fixture(t); const first = await prepareEnvironment(f.options)
  let broken = true
  const second = await prepareEnvironment({ ...f.options, command: async (cmd, args) => {
    if (broken && args.includes('check')) { broken = false; throw Error('broken interpreter') }
    await f.options.command(cmd, args)
  } })
  assert.equal(first.environment, second.environment)
  assert.ok((await readdir(join(f.root, 'environments'))).some(x => x.startsWith(first.environment + '.damaged-')))
})
test('low disk and explicit invalid Python fail before changing any environment', async t => {
  const f = await fixture(t)
  await assert.rejects(prepareEnvironment({ ...f.options, disk: async () => { throw Error('low disk') } }), /low disk/)
  await assert.rejects(prepareEnvironment({ ...f.options, explicitPython: '/missing', discover: async () => { throw Error('missing') } }), /指定的 Python/)
  assert.equal(f.commands.length, 0)
})
test('cancelled preparation never writes completion', async t => {
  const f = await fixture(t), abort = new AbortController()
  await assert.rejects(prepareEnvironment({ ...f.options, signal: abort.signal, command: async (cmd, args) => { await f.options.command(cmd, args); if (args.includes('install')) abort.abort() } }))
  const [slot] = await readdir(join(f.root, 'environments'))
  await assert.rejects(readFile(join(f.root, 'environments', slot, 'complete.json')), /ENOENT/)
})
function release(version: string, migrations: Record<string, string> = { '001_init.sql': digest('migration') }): ComponentRelease {
  const content = { version, files: { 'payload': digest('payload') }, migrations }
  return { format: 1, ...content, id: digest(JSON.stringify(content)) }
}
test('component payload tampering is rejected before preparation', async t => {
  const f = await fixture(t); const candidate = release('1.0.0')
  await writeFile(join(f.pkg, 'component-release.json'), JSON.stringify(candidate)); await writeFile(join(f.pkg, 'payload'), 'payload')
  assert.equal((await componentRelease(f.pkg)).id, candidate.id)
  await writeFile(join(f.pkg, 'payload'), 'tampered')
  await assert.rejects(componentRelease(f.pkg), /校验失败/)
})
test('compatible upgrade and rollback retain previous release; migration rewrite is blocked without mutating active pointer', async t => {
  const f = await fixture(t), old = release('1.0.0'), next = release('1.1.0')
  await activateComponents(f.root, old, 'old-env')
  await checkComponentCompatibility(f.root, next)
  await activateComponents(f.root, next, 'next-env')
  assert.equal(JSON.parse(await readFile(join(f.root, 'previous-release.json'), 'utf8')).release.id, old.id)
  await assert.rejects(checkComponentCompatibility(f.root, release('2.0.0', { '001_init.sql': digest('changed') })), /不兼容/)
  assert.equal(JSON.parse(await readFile(join(f.root, 'active-release.json'), 'utf8')).release.id, next.id)
  await checkComponentCompatibility(f.root, old)
  await activateComponents(f.root, old, 'old-env')
  assert.equal(JSON.parse(await readFile(join(f.root, 'active-release.json'), 'utf8')).release.id, old.id)
})
test('download cancellation removes partial files and does not retry another source', async t => {
  const f = await fixture(t), abort = new AbortController(); let calls = 0
  const fetcher = (async (_url: any, options: any) => {
    calls++
    return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array([1])); options.signal.addEventListener('abort', () => controller.error(options.signal.reason)); setTimeout(() => abort.abort(), 25)
    } }))
  }) as typeof fetch
  await assert.rejects(downloadArtifact({ url: 'https://example.invalid/fixed', sha256: digest('fixed'), downloadBytes: 100, expandedBytes: 100 }, join(f.root, 'cache/file.tgz'), fetcher, undefined, abort.signal))
  assert.equal(calls, 1); assert.deepEqual(await readdir(join(f.root, 'cache')), [])
})
test('preparation command and descendant exit when parent pipe closes, including a SIGTERM-resistant command', { timeout: 10000 }, async () => {
  const wrapper = spawn(process.execPath, ['runtime/plugin-command.mjs', process.execPath, '-e', 'process.on("SIGTERM",()=>{});console.log(process.pid);setInterval(()=>{},1000)'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const pid = await new Promise<number>((resolve, reject) => { wrapper.stdout.once('data', data => resolve(Number(String(data).trim()))); wrapper.once('error', reject) })
  wrapper.stdin.end()
  await new Promise<void>(resolve => wrapper.once('close', () => resolve()))
  await delay(30)
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('interrupted candidate with a new migration leaves old active; activated new migration forbids rollback', async t => {
  const f = await fixture(t), old = release('1.0.0')
  const next = release('1.1.0', { ...old.migrations, '002_new.sql': digest('new migration') })
  await activateComponents(f.root, old, 'old-environment')
  const before = await readFile(join(f.root, 'active-release.json'), 'utf8')
  await checkComponentCompatibility(f.root, next)
  const abort = new AbortController()
  await assert.rejects(prepareEnvironment({ ...f.options, signal: abort.signal, command: async (cmd,args) => {
    await f.options.command(cmd,args); if (args.includes('install')) abort.abort()
  } }))
  assert.equal(await readFile(join(f.root, 'active-release.json'), 'utf8'), before)
  await checkComponentCompatibility(f.root, old)
  const ready = await prepareEnvironment(f.options)
  await activateComponents(f.root, next, ready.environment)
  await assert.rejects(checkComponentCompatibility(f.root, old), /不兼容/)
  assert.equal(JSON.parse(await readFile(join(f.root, 'active-release.json'), 'utf8')).release.id, next.id)
  assert.equal(JSON.parse(await readFile(join(f.root, 'previous-release.json'), 'utf8')).release.id, old.id)
})
