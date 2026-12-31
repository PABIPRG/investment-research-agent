import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { prepareEnvironment, componentRelease, activateComponents, checkComponentCompatibility, dependencyPlanRunner, environmentProbeRunner, type ComponentRelease } from '../distribution/plugin-environment.js'
import { downloadArtifact } from '../distribution/bootstrap/artifact.js'
import { dependencyContractRunner, dependencyReuseRunner } from '../distribution/dependency-reuse.js'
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
  const stages: import('../distribution/plugin-environment.js').PreparationProgress[] = []
  await prepareEnvironment({ ...f.options, progress: async state => { stages.push(state) } })
  assert.equal(stages.at(-1)?.dependenciesInstalled, true)
  assert.equal(f.commands.some(args => args.includes('install')), false)
  assert.ok(f.commands.some(args => args.includes('check')))
  assert.ok(f.commands.some(args => args[0] === '-c'))
})

test('a semantically unchanged lock reuses the completed slot even when its raw text changes', async t => {
  const f = await fixture(t)
  const command = async (cmd: string, args: string[], output?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (args[1] === dependencyContractRunner) output?.(JSON.stringify({ fixture: digest('same artifact') }))
  }
  const old = await prepareEnvironment({ ...f.options, command })
  await writeFile(join(f.pkg, 'requirements.lock'), '# updated comments\nfixture==1.0 --hash=sha256:' + '0'.repeat(64))
  f.commands.length = 0
  const ready = await prepareEnvironment({ ...f.options, command })
  assert.equal(ready.environment, old.environment)
  assert.equal(f.commands.some(args => args.includes('install') || args.includes('venv')), false)
  f.commands.length = 0
  const started = await prepareEnvironment({ ...f.options, command, startup: true })
  assert.equal(started.environment, old.environment)
  assert.ok(f.commands.some(args => args[1]?.includes('import huohuo.server')))
  assert.equal(f.commands.some(args => args.includes('check') || args.includes('install')), false)
})

test('changed artifacts install separately, reuse only unchanged contracts and leave the previous slot untouched on failure', async t => {
  const f = await fixture(t)
  let upgraded = false, fail = false
  const contracts = () => ({ unchanged: digest('same artifact'), fixture: digest(upgraded ? 'new artifact' : 'old artifact') })
  const command = async (cmd: string, args: string[], output?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (args[1] === dependencyContractRunner) output?.(JSON.stringify(contracts()))
    if (args[1] === dependencyReuseRunner) {
      assert.deepEqual(JSON.parse(args[3]), ['unchanged'])
      output?.('["unchanged"]')
    }
    if (args[1] === dependencyPlanRunner) output?.('["fixture"]')
    if (fail && args.includes('install')) throw Error('controlled install failure')
  }
  const old = await prepareEnvironment({ ...f.options, command })
  const markerPath = join(f.root, 'environments', old.environment, 'complete.json')
  const before = await readFile(markerPath)
  await writeFile(join(f.pkg, 'requirements.lock'), 'fixture==2.0 --hash=sha256:' + '1'.repeat(64))
  upgraded = fail = true
  const events: import('../distribution/plugin-environment.js').PreparationProgress[] = []
  await assert.rejects(prepareEnvironment({ ...f.options, command, progress: async value => { events.push(value) } }), /controlled install failure/)
  assert.deepEqual(await readFile(markerPath), before)
  const candidate = (await readdir(join(f.root, 'environments'))).find(name => name !== old.environment)!
  await assert.rejects(readFile(join(f.root, 'environments', candidate, 'complete.json')), /ENOENT/)
  assert.ok(events.some(event => event.dependenciesReused === 1 && event.dependencyCount === 1))
  fail = false
  const ready = await prepareEnvironment({ ...f.options, command })
  assert.notEqual(ready.environment, old.environment)
  assert.deepEqual(await readFile(markerPath), before)
})

test('a failed dependency copy discards only the candidate and falls back to the locked installer', async t => {
  const f = await fixture(t)
  let upgraded = false
  const command = async (cmd: string, args: string[], output?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (args[1] === dependencyContractRunner) output?.(JSON.stringify({ unchanged: digest('same'), fixture: digest(upgraded ? 'next' : 'old') }))
    if (args[1] === dependencyReuseRunner) throw Error('copy unavailable')
  }
  const old = await prepareEnvironment({ ...f.options, command })
  upgraded = true
  await writeFile(join(f.pkg, 'requirements.lock'), 'fixture==2.0 --hash=sha256:' + '1'.repeat(64))
  f.commands.length = 0
  await prepareEnvironment({ ...f.options, command })
  assert.equal(f.commands.filter(args => args.includes('venv')).length, 2)
  assert.ok(f.commands.filter(args => args.includes('install')).every(args => args.includes('--require-hashes')))
  assert.ok(await readFile(join(f.root, 'environments', old.environment, 'complete.json')))
})
test('first preparation falls back for a stalled source and missing pins, then reuses the working index', async t => {
  const f = await fixture(t)
  const { DependencySourceError } = await import('../distribution/plugin-environment.js')
  const events: string[] = []
  await prepareEnvironment({ ...f.options, progress: async event => { events.push(event.stage) }, command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (!args.includes('install')) return
    const index = args[args.indexOf('--index-url') + 1]
    if (index === 'https://pypi.org/simple') throw new DependencySourceError('network', 'read timed out')
    if (index === 'https://pypi.tuna.tsinghua.edu.cn/simple') throw new DependencySourceError('missing-distribution', 'pin unavailable')
  } })
  const installs = f.commands.filter(args => args.includes('install'))
  assert.deepEqual(installs.map(args => args[args.indexOf('--index-url') + 1]), [
    'https://pypi.org/simple', 'https://pypi.tuna.tsinghua.edu.cn/simple',
    'https://mirrors.ustc.edu.cn/pypi/simple', 'https://mirrors.ustc.edu.cn/pypi/simple',
  ])
  assert.equal(events.filter(stage => stage === '正在切换业务依赖下载源').length, 2)
  assert.ok(installs.every(args => args.includes('--require-hashes') && !args.includes('--extra-index-url')))
})
test('a source-independent installation failure never triggers mirror fallback', async t => {
  const f = await fixture(t)
  await assert.rejects(prepareEnvironment({ ...f.options, command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) throw Error('hash mismatch')
  } }), /hash mismatch/)
  assert.equal(f.commands.filter(args => args.includes('install')).length, 1)
})
test('an explicitly configured private index is the only dependency source used', async t => {
  const f = await fixture(t)
  const { DependencySourceError } = await import('../distribution/plugin-environment.js')
  await assert.rejects(prepareEnvironment({ ...f.options, pipIndex: 'https://packages.example.invalid/simple', command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) throw new DependencySourceError('network', 'index unavailable')
  } }), /index unavailable/)
  const installs = f.commands.filter(args => args.includes('install'))
  assert.equal(installs.length, 1)
  assert.equal(installs[0][installs[0].indexOf('--index-url') + 1], 'https://packages.example.invalid/simple')
})
test('preparation publishes the dependency count before the first install', async t => {
  const f = await fixture(t)
  const events: unknown[] = []
  await prepareEnvironment({ ...f.options, progress: async value => { events.push(value) }, onDependencyPlan: names => { events.push(names) }, command: async (cmd, args, onStdout?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (onStdout) { onStdout('["numpy",'); onStdout('"requests"]\n') }
    if (args.includes('install')) events.push('install')
  } })
  assert.deepEqual(events.slice(2), [
    ['numpy', 'requests'], { stage: '准备并校验业务依赖', dependencyCount: 2 }, 'install', 'install',
    { stage: '检查依赖版本与可用性', dependencyCount: 2, dependenciesInstalled: true },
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
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', dependencyPlanRunner, build, runtime], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: site },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['runtime-new', 'runtime-old'])
})

test('startup checks provider availability without importing its eager provider catalogue', async t => {
  const f = await fixture(t)
  const site = join(f.root, 'site')
  await mkdir(join(site, 'akshare'), { recursive: true })
  await mkdir(join(site, 'huohuo'))
  await writeFile(join(site, 'akshare/__init__.py'), 'raise RuntimeError("Provider catalogue should load only when a research tool is called")\n')
  await writeFile(join(site, 'huohuo/__init__.py'), '')
  await writeFile(join(site, 'huohuo/server.py'), '')
  for (const name of ['pydantic', 'requests', 'numpy', 'pandas', 'py_mini_racer']) await writeFile(join(site, name + '.py'), '')
  const python = process.platform === 'win32' ? 'python' : 'python3'
  const env = { ...process.env, PYTHONPATH: site, PYTHONDONTWRITEBYTECODE: '1' }
  const healthy = spawnSync(python, ['-c', environmentProbeRunner], { encoding: 'utf8', env })
  assert.equal(healthy.status, 0, healthy.stderr)
  await writeFile(join(site, 'numpy.py'), 'raise ImportError("Native runtime unavailable")\n')
  const broken = spawnSync(python, ['-c', environmentProbeRunner], { encoding: 'utf8', env })
  assert.notEqual(broken.status, 0)
  assert.match(broken.stderr, /Native runtime unavailable/)
})
test('plugin dependency lock includes the active akshare runtime on each platform', () => {
  const lock = join(process.cwd(), 'product/dsh-plugin/requirements.lock')
  const runner = String.raw`from pathlib import Path
import sys
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.markers import default_environment
from pip._vendor.packaging.utils import canonicalize_name
lines = Path(sys.argv[1]).read_text().replace(chr(92) + chr(10), ' ').splitlines()
for platform, expected in [('Linux', {'py-mini-racer', 'akracer'}), ('Darwin', {'mini-racer'}), ('Windows', {'mini-racer'})]:
    environment = default_environment()
    environment['platform_system'] = platform
    active = set()
    for line in lines:
        if not line.strip():
            continue
        req = Requirement(line.split('--hash=', 1)[0].strip())
        if req.marker is None or req.marker.evaluate(environment):
            active.add(canonicalize_name(req.name))
    assert (active & {'mini-racer', 'py-mini-racer', 'akracer'}) == expected, platform`
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', runner, lock], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})
test('a failed count does not stop installation, but cancellation during the count does', async t => {
  const f = await fixture(t)
  const abort = new AbortController()
  const events: unknown[] = []
  await prepareEnvironment({ ...f.options, progress: async value => { events.push(value) }, command: async (cmd, args, onStdout) => {
    if (onStdout) { onStdout('["numpy","requests"]\n'); throw Error('count unavailable') }
    await f.options.command(cmd, args)
  } })
  assert.deepEqual(events[2], { stage: '准备并校验业务依赖', dependencyCount: undefined })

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
test('managed Python switches to the binary asset endpoint and checks the pinned archive', async t => {
  if (process.platform === 'linux' && !(process.report.getReport() as any).header?.glibcVersionRuntime) return t.skip('managed Python requires glibc')
  const f = await fixture(t)
  const python = gzipSync(Buffer.alloc(1024))
  const url = 'https://primary.example.invalid/archive'
  const apiAsset = 'https://fallback.example.invalid/asset'
  const sha256 = createHash('sha256').update(python).digest('hex')
  const artifact = { url, apiAsset, sha256, downloadBytes: python.length, expandedBytes: 1024, executable: 'python', build: 'fixture' }
  await writeFile(join(f.pkg, 'python-catalog.json'), JSON.stringify({ format: 1, platforms: { [`${process.platform}-${process.arch}`]: artifact } }))
  const downloads: string[] = []
  const stages: string[] = []
  await prepareEnvironment({ ...f.options, managed: true, progress: async event => { stages.push(event.stage) }, fetcher: async (input, init) => {
    if (input === apiAsset) assert.equal(new Headers(init?.headers).get('accept'), 'application/octet-stream')
    if (init?.method === 'HEAD') return new Response(null, { status: input === url ? 200 : 503 })
    downloads.push(String(input))
    return input === url ? new Response(null, { status: 503 }) : new Response(new Uint8Array(python))
  } })
  assert.deepEqual(downloads, [url, apiAsset])
  assert.ok(stages.includes('正在切换 Python 下载源'))
  assert.deepEqual(await readFile(join(f.root, 'cache', sha256 + '.tgz')), python)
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
test('truncated downloads bypass cache on fallback without deleting shared cached files', async t => {
  const f = await fixture(t)
  const { DependencySourceError } = await import('../distribution/plugin-environment.js')
  await mkdir(join(f.root, 'cache/pip'), { recursive: true })
  await writeFile(join(f.root, 'cache/pip/healthy'), 'keep')
  let first = true
  await prepareEnvironment({ ...f.options, command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install') && first) { first = false; throw new DependencySourceError('incomplete-download', 'short body') }
  } })
  const installs = f.commands.filter(args => args.includes('install'))
  assert.ok(installs[0].includes('--cache-dir'))
  assert.ok(installs.slice(1).every(args => args.includes('--no-cache-dir') && args.includes('--require-hashes')))
  assert.equal(await readFile(join(f.root, 'cache/pip/healthy'), 'utf8'), 'keep')
})
test('a truncated explicit source gets one bounded retry on the same source', async t => {
  const f = await fixture(t)
  const { DependencySourceError } = await import('../distribution/plugin-environment.js')
  await assert.rejects(prepareEnvironment({ ...f.options, pipIndex: 'https://packages.example.invalid/simple', command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) throw new DependencySourceError('incomplete-download', 'short body')
  } }), /short body/)
  const installs = f.commands.filter(args => args.includes('install'))
  assert.equal(installs.length, 2)
  assert.ok(installs[1].includes('--no-cache-dir'))
})
test('installed version validation ignores inactive markers and checks both locks', async t => {
  const f = await fixture(t)
  const { dependencyVerificationRunner } = await import('../distribution/plugin-environment.js')
  const lock = join(f.pkg, 'requirements.lock'), build = join(f.pkg, 'build-requirements.lock')
  const hash = '--hash=sha256:' + '0'.repeat(64)
  await writeFile(lock, `active==1.0 ${hash}\ninactive==1.0 ; python_version < '3' ${hash}\n`)
  await writeFile(build, `build==2.0 ${hash}\n`)
  const setup = `import importlib.metadata as m\nm.version = lambda name: {'active': '1.0', 'build': '2.0'}[name]\n`
  const run = (extra = '') => spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setup + extra + dependencyVerificationRunner, build, lock], { encoding: 'utf8' })
  const valid = run()
  assert.equal(valid.status, 0, valid.stderr)
  assert.notEqual(run("m.version = lambda name: '0.0'\n").status, 0)
})

test('a failed retry on an explicit source cannot mark an incomplete environment ready', async t => {
  const f = await fixture(t)
  const { DependencySourceError } = await import('../distribution/plugin-environment.js')
  let attempt = 0
  await assert.rejects(prepareEnvironment({ ...f.options, pipIndex: 'https://packages.example.invalid/simple', command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) throw new DependencySourceError(++attempt === 1 ? 'incomplete-download' : 'network', 'offline')
  } }), /offline/)
  assert.equal(attempt, 2)
  const [slot] = await readdir(join(f.root, 'environments'))
  await assert.rejects(readFile(join(f.root, 'environments', slot, 'complete.json')), /ENOENT/)
})

test('dependency completion is published only after both installs succeed and before validation', async t => {
  const f = await fixture(t)
  let installed = false, installs = 0
  await prepareEnvironment({ ...f.options, progress: async state => {
    if (state.dependenciesInstalled) { assert.equal(installs, 2); installed = true }
  }, command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) installs++
    if (args.includes('check')) assert.equal(installed, true)
  } })
  const states: boolean[] = []
  await assert.rejects(prepareEnvironment({ ...f.options, root: join(f.root, 'failed'), progress: async state => { states.push(Boolean(state.dependenciesInstalled)) }, command: async (cmd, args) => {
    await f.options.command(cmd, args)
    if (args.includes('install')) throw Error('failed installation')
  } }), /failed installation/)
  assert.ok(!states.includes(true))
})

test('a managed interpreter survives archive cleanup without contacting any download source', async t => {
  if (process.platform === 'linux' && !(process.report.getReport() as any).header?.glibcVersionRuntime) return t.skip('managed Python requires glibc')
  const f = await fixture(t)
  const sha256 = digest('installed')
  const artifact = { url: 'https://unreachable.invalid/python', sha256, downloadBytes: 1024, expandedBytes: 1024, executable: 'python', build: 'fixture' }
  await writeFile(join(f.pkg, 'python-catalog.json'), JSON.stringify({ format: 1, platforms: { [process.platform + '-' + process.arch]: artifact } }))
  const dir = join(f.root, 'runtimes', sha256)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'complete.json'), JSON.stringify({ sha256 }))
  let requests = 0
  await prepareEnvironment({ ...f.options, managed: true, fetcher: async () => { requests++; throw Error('offline') } })
  assert.equal(requests, 0)
  assert.ok(f.commands.some(args => args[1]?.includes('sys.version_info')))
  await assert.rejects(prepareEnvironment({ ...f.options, managed: true, preserveCompleted: true,
    fetcher: async () => { requests++; throw Error('offline') },
    command: async () => { throw Error('unavailable') } }), /托管 Python/)
  assert.equal(requests, 0)
  assert.equal(JSON.parse(await readFile(join(dir, 'complete.json'), 'utf8')).sha256, sha256)
})

test('a healthy startup verifies installed versions and imports locally without running pip or reinstalling', async t => {
  const f = await fixture(t)
  const command = async (cmd: string, args: string[], output?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (args[1] === dependencyContractRunner) output?.(JSON.stringify({ fixture: digest('fixture') }))
  }
  await prepareEnvironment({ ...f.options, command })
  f.commands.length = 0
  const options = { ...f.options, command, startup: true, onPreparationRequired: () => assert.fail('unneeded preparation') }
  await prepareEnvironment(options)
  assert.equal(f.commands.length, 1)
  assert.match(f.commands[0][1], /Dependency versions differ/)
  assert.match(f.commands[0][1], /import huohuo.server/)
  assert.equal(f.commands.some(args => args.includes('install') || args.includes('check')), false)
})

test('a candidate import failure never quarantines the active environment during preflight', async t => {
  const f = await fixture(t)
  const old = await prepareEnvironment(f.options)
  const path = join(f.root, 'environments', old.environment, 'complete.json')
  const before = await readFile(path)
  const options = { ...f.options, preserveCompleted: true, command: async (cmd: string, args: string[]) => {
    if (args[1] === environmentProbeRunner) throw Error('candidate import failed')
    await f.options.command(cmd, args)
  } }
  await assert.rejects(prepareEnvironment(options))
  assert.deepEqual(await readFile(path), before)
  assert.deepEqual(await readdir(join(f.root, 'environments')), [old.environment])
})

test('legacy receipts are enriched once and a broken local probe triggers bounded repair', async t => {
  const f = await fixture(t)
  const ready = await prepareEnvironment(f.options)
  const marker = join(f.root, 'environments', ready.environment, 'complete.json')
  let damaged = false, repairs = 0
  const command = async (cmd: string, args: string[], output?: (chunk: string) => void) => {
    await f.options.command(cmd, args)
    if (args[1] === dependencyContractRunner) output?.(JSON.stringify({ fixture: digest('fixture') }))
    if (damaged && args[1]?.includes('import huohuo.server')) throw Error('missing module')
    if (args[1] === 'venv') damaged = false
  }
  const options = { ...f.options, command, startup: true, onPreparationRequired: () => { repairs++ } }
  await prepareEnvironment(options)
  assert.equal(JSON.parse(await readFile(marker, 'utf8')).contract.fixture, digest('fixture'))
  assert.equal(repairs, 0)
  damaged = true
  f.commands.length = 0
  await prepareEnvironment(options)
  assert.equal(repairs, 1)
  assert.equal(f.commands.filter(args => args.includes('venv')).length, 1)
  f.commands.length = 0
  await prepareEnvironment(options)
  assert.equal(f.commands.length, 1)
  assert.equal(repairs, 1)
})

test('preflight never replaces an active or previous slot whose receipt was lost', async t => {
  for (const pointer of ['active-release.json', 'previous-release.json']) {
    const f = await fixture(t)
    const { environment } = await prepareEnvironment(f.options)
    const dir = join(f.root, 'environments', environment)
    await rm(join(dir, 'complete.json'))
    await writeFile(join(dir, 'pyvenv.cfg'), 'previously usable')
    await writeFile(join(f.root, pointer), JSON.stringify({ environment }))
    await assert.rejects(prepareEnvironment({ ...f.options, preserveCompleted: true }), /完成记录缺失/)
    assert.equal(await readFile(join(dir, 'pyvenv.cfg'), 'utf8'), 'previously usable')
  }
})
