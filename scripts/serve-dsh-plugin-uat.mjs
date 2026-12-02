// Fresh local fixture only: an installed plugin tgz, native DSH Web, and real Service/SQLite.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, writeFile, realpath, access, chmod, lstat, open } from 'node:fs/promises'
import { dirname, basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { constants } from 'node:fs'

if (process.argv.includes('--help')) {
  console.log('HUOHUO_PYTHON=/absolute/python node scripts/serve-dsh-plugin-uat.mjs [plugin.tgz] [--audit] [--reuse]\nThe web profile must already have the exact tgz installed in artifacts/dsh-plugin-uat/dsh/profiles/web. No normal instance is opened. The current authentication URL is written only to mode-600 runtime.json. --reuse accepts only this output directory\'s own current synthetic fixture and preserves its facts and mandates. Ctrl+C stops this fixture.')
  process.exit(0)
}
const reuse = process.argv.includes('--reuse')
const startedAt = new Date().toISOString()
const root = fileURLToPath(new URL('../', import.meta.url))
const out = resolve(process.env.HUOHUO_PLUGIN_UAT_OUT ?? join(root, 'artifacts/dsh-plugin-uat'))
const port = Number(process.env.HUOHUO_PLUGIN_UAT_PORT ?? 18690)
const webPort = Number(process.env.HUOHUO_PLUGIN_UAT_WEB_PORT ?? 18691)
assert.ok([port, webPort].every(value => Number.isInteger(value) && value >= 1024 && value <= 65535) && port !== webPort)
const python = process.env.HUOHUO_PYTHON
assert.ok(python && isAbsolute(python), 'Specify this task\'s dedicated HUOHUO_PYTHON; no old instance is inspected.')
await access(python)
const suppliedTarball = process.argv.slice(2).find(value => !value.startsWith('--'))
const report = suppliedTarball ? null : JSON.parse(await readFile(join(root, 'artifacts/dsh-plugin/package-report.json'), 'utf8'))
const tarball = resolve(suppliedTarball ?? report.tarball)
const archive = await readFile(tarball)
const sha256 = createHash('sha256').update(archive).digest('hex')
if (report) assert.equal(report.sha256, sha256, 'Plugin report and tarball differ.')
const dshHome = join(out, 'dsh'), profile = join(dshHome, 'profiles/web')
const profileManifest = JSON.parse(await readFile(join(profile, 'package.json'), 'utf8'))
for (const bundle of ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@pab-iprg/huohuo-dsh']) {
  assert.ok(profileManifest.dsh?.profile?.bundles?.includes(bundle), `The native web profile must already contain ${bundle}.`)
}
const installed = await realpath(join(profile, 'node_modules/@pab-iprg/huohuo-dsh'))
assert.notEqual(await realpath(join(profile, 'node_modules')), await realpath(join(root, 'node_modules')), 'Source node_modules symlinks cannot stand in for installation.')
const execute = promisify(execFile)
const manifest = JSON.parse((await execute('tar', ['-xOzf', tarball, 'package/package.json'])).stdout)
assert.equal(manifest.name, '@pab-iprg/huohuo-dsh')
for (const path of ['host.js', 'agent.js', 'cordis.patch.yml']) {
  const { stdout } = await execute('tar', ['-xOzf', tarball, `package/${path}`], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 })
  assert.deepEqual(await readFile(join(installed, path)), stdout, `Installed ${path} differs; reinstall this exact tgz first.`)
}
// Check both listeners before creating state. No attempt is made to stop another process.
for (const value of [port, webPort]) {
  const { createServer } = await import('node:net')
  await new Promise((resolvePort, reject) => {
    const probe = createServer(); probe.once('error', reject)
    probe.listen(value, '127.0.0.1', () => probe.close(error => error ? reject(error) : resolvePort()))
  })
}
const instances = join(out, 'instances')
const writePrivate = async (path, value) => {
  await writeFile(path, value, { mode: 0o600 }); await chmod(path, 0o600)
}
async function privateFixtureJSON(path) {
  const before = await lstat(path)
  assert.ok(before.isFile() && !before.isSymbolicLink() && before.size <= 64 * 1024, 'Fixture state must be a small regular file.')
  assert.ok(process.platform === 'win32' || (before.uid === process.getuid?.() && (before.mode & 0o077) === 0), 'Fixture state must be private to this user.')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const after = await file.stat()
    assert.ok(before.dev === after.dev && before.ino === after.ino && after.size <= 64 * 1024, 'Fixture state changed while reading.')
    return JSON.parse(await file.readFile('utf8'))
  } finally { await file.close() }
}
let instance, config
if (reuse) {
  // The only state we inspect is this task output's runtime pointer and its confined fixture.
  const saved = await privateFixtureJSON(join(out, 'runtime.json'))
  assert.ok(saved.model === 'controlled' && saved.provider === 'synthetic' && saved.source_linked === false && saved.worker_started === false,
    "Only this task's controlled plugin fixture can be reused.")
  assert.ok(saved.api === port && saved.web === webPort && saved.profile === profile && saved.dsh_home === dshHome,
    'Reuse must preserve the same profile and listener ports.')
  assert.ok(typeof saved.instance === 'string' && isAbsolute(saved.instance) && /^fixture-[A-Za-z0-9_-]+$/.test(basename(saved.instance)))
  const directory = await lstat(saved.instance)
  assert.ok(directory.isDirectory() && !directory.isSymbolicLink(), 'The reused fixture directory cannot be a symlink.')
  instance = await realpath(saved.instance)
  assert.ok(dirname(instance) === await realpath(instances) && resolve(saved.instance) === instance, "The fixture must be directly inside this output's instances/ directory.")
  config = await privateFixtureJSON(join(instance, 'instance.json'))
  assert.ok(config.version === 1 && config.host === '127.0.0.1' && config.port === port
    && config.provider === 'huohuo-skills-fixture' && config.model === 'controlled'
    && /^[a-f0-9-]{36}$/i.test(config.principal) && /^[A-Za-z0-9_-]{16,256}$/.test(config.user_token)
    && /^[A-Za-z0-9_-]{16,256}$/.test(config.worker_token), 'The confined instance is not a controlled fixture.')
  assert.ok(config.database === join(instance, 'business.sqlite3') && config.workspace === join(instance, 'workspace')
    && config.dsh_home === dshHome && isAbsolute(config.python) && await realpath(config.python) === await realpath(python),
    'The fixture database, workspace, DSH home or Python identity escaped its expected location.')
  for (const path of [config.database, config.workspace, join(instance, 'home'), join(instance, 'tmp')]) {
    assert.ok(!(await lstat(path)).isSymbolicLink() && await realpath(path) === path, 'Fixture resources cannot be symlinked outside their owned directory.')
  }
} else {
  await mkdir(instances, { recursive: true, mode: 0o700 })
  instance = await mkdtemp(join(instances, 'fixture-'))
  await chmod(instance, 0o700)
  config = { version: 1, host: '127.0.0.1', port, principal: randomUUID(),
    user_token: randomBytes(32).toString('base64url'), worker_token: randomBytes(32).toString('base64url'),
    database: join(instance, 'business.sqlite3'), dsh_home: dshHome, workspace: join(instance, 'workspace'),
    provider: 'huohuo-skills-fixture', model: 'controlled', python }
  await mkdir(config.workspace, { mode: 0o700 })
  await writePrivate(join(instance, 'instance.json'), JSON.stringify(config, null, 2) + '\n')
  for (const path of [join(instance, 'home'), join(instance, 'tmp')]) await mkdir(path, { mode: 0o700 })
}
const proof = join(instance, 'proof.jsonl'), audit = process.argv.includes('--audit')
const fixtureModel = join(root, 'lib/tests/progressive-model.js')
const auditModule = join(root, 'lib/tests/dsh-plugin-runtime-audit.js')
await access(fixtureModel); if (audit) await access(auditModule)
// An extra overlay leaves the native profile and plugin-add bundle list intact.
const overlay = join(instance, 'controlled.patch.yml')
await writePrivate(overlay, `- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n- id: llm-deepseek\n  disabled: true\n- id: llm-deepseek-account\n  disabled: true\n- id: llm-pi-ai\n  disabled: true\n- id: agent-default-model\n  config:\n    provider: huohuo-skills-fixture\n    model: controlled\n- insert:\n    - id: huohuo-plugin-uat-model\n      name: ${JSON.stringify(fixtureModel)}\n      config:\n        excludedSkills: [huohuo-deliverables]\n${audit ? `    - id: huohuo-plugin-runtime-audit\n      name: ${JSON.stringify(auditModule)}\n` : ''}`)
const env = { PATH: process.env.PATH, HOME: join(instance, 'home'), TMPDIR: join(instance, 'tmp'),
  LANG: process.env.LANG ?? 'en_US.UTF-8', DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1',
  PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8',
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1,localhost',
  http_proxy: 'http://127.0.0.1:1', https_proxy: 'http://127.0.0.1:1', no_proxy: '127.0.0.1,localhost',
  HUOHUO_SKILLS_PROOF: proof, HUOHUO_PLUGIN_UAT_AUDIT: join(instance, 'runtime-audit.json'),
  HUOHUO_PLUGIN_UAT_EXPECTED_TICKER: '600519',
  ...(audit ? { HUOHUO_PLUGIN_UAT_RESEARCH_FIXTURE: 'evidence-ui-server' } : {}) }
let api, web, launchUrl, webLog = '', apiLog = '', closing = false, fatal
const pids = () => ({ harness_pid: process.pid, api_pid: api?.pid ?? null, web_pid: web?.pid ?? null })
const recordProcesses = status => writePrivate(join(out, 'processes.json'), JSON.stringify({
  status, instance, profile, ports: [port, webPort], started_at: startedAt, ...pids(),
}, null, 2) + '\n')
const redact = text => String(text).replace(/\?token=[^\s\u001b]+/g, '?token=[redacted]')
  .replaceAll(config.user_token, '[redacted]').replaceAll(config.worker_token, '[redacted]')
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  await new Promise(resolveStop => {
    child.once('exit', resolveStop); child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
    child.once('exit', () => clearTimeout(timeout))
  })
}
let finish
const lifetime = new Promise(resolveLifetime => { finish = resolveLifetime })
const interrupt = () => finish()
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt)
function watch(child, label) {
  child.once('error', error => { if (!closing) { fatal = error; finish() } })
  child.once('exit', code => { if (!closing) { fatal ??= new Error(`${label} exited (${code}).`); finish() } })
}
const apiCall = async (path, body) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${config.user_token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(3000) })
  assert.ok(response.ok, `Fixture API ${path}: HTTP ${response.status}`); return response.json()
}
try {
  api = spawn(python, [join(root, audit ? 'tests/evidence-ui-server.py' : 'tests/night_research_server.py'), join(instance, 'instance.json')], {
    cwd: root, env: { ...env, PYTHONPATH: join(root, 'sidecar'), PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
  watch(api, 'sidecar')
  await recordProcesses('starting-api')
  for (const stream of [api.stdout, api.stderr]) stream.on('data', value => { apiLog += String(value) })
  let ready = false
  for (let tries = 0; tries < 150; tries++) {
    if (fatal) throw fatal
    try { await apiCall('/health'); ready = true; break } catch { await delay(100) }
  }
  assert.ok(ready, 'Fixture sidecar did not become ready. See the private API log.')
  if (!reuse) {
    const preview = await apiCall('/investment/preview', { command: 'holding', payload: {
      ticker: '600519', name: '合成验收贵州茅台', quantity: 100, cost_price: 1000,
      effective_at: '2026-01-01T00:00:00+08:00', reason: '明确合成 DSH 插件验收持仓，不代表真实投资记录' } })
    await apiCall('/investment/commit', { preview_id: preview.preview_id, request_key: randomUUID() })
    assert.equal((await apiCall('/mandates')).items.length, 0)
  }
  const facts = await apiCall('/investment')
  assert.ok(facts.holdings.some(row => row.ticker === '600519' && row.quantity === 100), 'The reused fixture must retain its original synthetic holding; no automatic reseed is allowed.')
  const dsh = process.env.HUOHUO_DSH_BIN ?? join(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
  web = spawn(process.execPath, [dsh, '--profile', 'web', '--patch', overlay,
    '--host', '127.0.0.1', '--port', String(webPort), '--no-open'], {
    cwd: config.workspace, env, stdio: ['ignore', 'pipe', 'pipe'] })
  watch(web, 'web')
  await recordProcesses('starting-web')
  for (const stream of [web.stdout, web.stderr]) stream.on('data', value => {
    webLog += String(value)
    const complete = webLog.slice(0, webLog.lastIndexOf('\n') + 1)
    launchUrl ??= complete.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s\u001b]+/)?.[0]
  })
  for (let tries = 0; tries < 600 && !launchUrl; tries++) { if (fatal) throw fatal; await delay(100) }
  assert.ok(launchUrl, 'DSH did not print its current authentication URL. See the private runtime log.')
  await writePrivate(join(out, 'runtime.json'), JSON.stringify({ instance, launchUrl, api: port, web: webPort,
    model: 'controlled', provider: 'synthetic', source_linked: false, profile, dsh_home: dshHome,
    package: { name: manifest.name, version: manifest.version, tarball, sha256, installed },
    audit: audit ? join(instance, 'runtime-audit.json') : null, worker_started: false, reused: reuse, research_fixture: audit ? 'evidence-ui-server' : null, started_at: startedAt, ...pids() }, null, 2) + '\n')
  await recordProcesses('ready')
  console.log(JSON.stringify({ status: 'ready', instance, ...pids(), runtime: join(out, 'runtime.json'),
    environment: 'fresh native DSH profile + installed tgz + synthetic API/SQLite; no worker, market or external provider',
    instructions: 'Open the current full URL from the private runtime file. Settings → 火火连接 → select the new instance directory. Select 火火 in a blank native chat. R02 reads holdings; U01 creates a mandate only after both native confirmations. Ctrl+C stops this fixture.' }, null, 2))
  await lifetime
  if (fatal) throw fatal
} catch (error) {
  console.error(redact(error?.stack ?? error)); process.exitCode = 1
} finally {
  closing = true
  await stop(web); await stop(api)
  await writePrivate(join(instance, 'runtime.log'), redact(webLog))
  await writePrivate(join(instance, 'api.log'), redact(apiLog))
  await writePrivate(join(out, 'runtime-stopped.json'), JSON.stringify({ instance, stopped_at: new Date().toISOString(),
    ports: [port, webPort], ...pids(), error: fatal ? redact(fatal.message) : null }, null, 2) + '\n')
  await recordProcesses('stopped')
  process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt)
}
