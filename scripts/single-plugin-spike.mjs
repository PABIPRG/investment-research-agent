// Reproducible isolated consumer launcher. Install host and native plugin first.
import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const source = fileURLToPath(new URL('../', import.meta.url))
const root = resolve(process.env.HUOHUO_SPIKE_ROOT ?? '/private/tmp/huohuo-single-plugin-spike')
const home = join(root, 'home'), dshHome = join(root, 'dsh')
await mkdir(root, { recursive: true, mode: 0o700 })
await mkdir(home, { recursive: true, mode: 0o700 })
const host = join(root, 'host/node_modules/@deepseek-ai/dsh/lib/bin.js')
const profileName = process.env.HUOHUO_SPIKE_PROFILE ?? 'web'
assert.ok(['web', 'huohuo'].includes(profileName))
const profile = join(dshHome, 'profiles', profileName)
const installed = join(profile, 'node_modules/@pab-iprg/huohuo-dsh')
const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
assert.equal(manifest.name, '@pab-iprg/huohuo-dsh')
const overlay = join(root, 'controlled.patch.yml')
const matrix = process.env.HUOHUO_SPIKE_MATRIX === '1'
const phase7 = process.env.HUOHUO_PHASE7 === '1'
const phase5 = phase7 || process.env.HUOHUO_PHASE5 === '1'
const stockListFixture = phase5 && !phase7 && process.env.HUOHUO_HISTORY_UAT !== '1'
  && process.env.HUOHUO_STORAGE_UAT !== '1'
const phase4 = phase5 || process.env.HUOHUO_PHASE4 === '1'
const modelPhase = phase4 || process.env.HUOHUO_PHASE3 === '1'
if (phase5) {
  try { await readFile(join(root, 'chat-plans.json')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; await writeFile(join(root, 'chat-plans.json'), await readFile(join(source, 'tests/phase5-plans.json')), { mode: 0o600 }) }
}
if (modelPhase) {
  // A CLI overlay takes precedence over the editable profile in rc.2. Seed only
  // this fresh test profile; subsequent selections use the native config editor.
  const patch = join(profile, 'cordis.patch.yml')
  const current = await readFile(patch, 'utf8')
  if (!current.includes('id: agent-default-model')) await writeFile(patch, current.replace(/^\[\]\s*$/m, '') + '\n- id: agent-default-model\n  config:\n    provider: single-plugin-fixture\n    model: A\n    reasoningEffort: deep\n', { mode: 0o600 })
}
await writeFile(overlay, `- id: ui-settings-models
  config:
    credentialOnboarding: false
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-pi-ai
  disabled: true
${modelPhase ? '' : `- id: agent-default-model
  config:
    provider: single-plugin-fixture
    model: controlled-host
`}- insert:
    - id: single-plugin-fixture
      name: ${JSON.stringify(join(source, matrix ? 'lib/tests/dsh-matrix-model.js' : phase7 ? 'lib/tests/phase4-model.js' : phase5 ? 'lib/tests/phase5-model.js' : phase4 ? 'lib/tests/phase4-model.js' : modelPhase ? 'lib/tests/phase3-model.js' : 'lib/tests/single-plugin-model.js'))}
${matrix ? `    - id: matrix-exit
      name: ${JSON.stringify(join(source, 'lib/tests/mandate-uat-exit.js'))}` : ''}
`, { mode: 0o600 })
const child = spawn(process.execPath, [host, profileName, '--patch', overlay, '--host', '127.0.0.1', '--port', process.env.HUOHUO_SPIKE_WEB_PORT ?? '19257', '--no-open'], {
  cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, HOME: home, TMPDIR: root, LANG: 'en_US.UTF-8',
    DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1', HUOHUO_SKILLS_PROOF: join(root, 'chat-proof.jsonl'),
    HUOHUO_PLUGIN_BASE_PYTHON: process.env.HUOHUO_PLUGIN_BASE_PYTHON,
    HUOHUO_PLUGIN_MANAGED_PYTHON: process.env.HUOHUO_PLUGIN_MANAGED_PYTHON,
    HUOHUO_PLUGIN_TEST_SIDECAR: join(source, process.env.HUOHUO_STORAGE_UAT === '1' ? 'tests/storage-sidecar.py' : process.env.HUOHUO_HISTORY_UAT === '1' ? 'tests/history-sidecar.py' : phase5 ? 'tests/phase5-sidecar.py' : phase4 ? 'tests/phase4-sidecar.py' : 'tests/single-plugin-sidecar.py'),
    HUOHUO_PLUGIN_PROOF: join(root, 'host-model-proof.jsonl'),
  },
})
let output = '', announced = false
const redact = value => value.replace(/\?token=[^\s\u001b]+/g, '?token=[redacted]')
let writing = Promise.resolve()
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
  output += chunk
  writing = writing.then(() => appendFile(join(root, 'web.log'), redact(String(chunk)), { mode: 0o600 }))
  const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s\u001b]+/)?.[0]
  if (url && !announced) {
    announced = true
    writing = writing.then(() => writeFile(join(root, 'runtime.json'), JSON.stringify({ launchUrl: url, pid: child.pid,
      ...(stockListFixture ? { fixture: 'plugin-phase5', model: 'controlled', provider: 'synthetic', web: Number(new URL(url).port) } : {}),
      root, profile, installed, instance: join(profile, 'huohuo-data'), environment: 'controlled local single-plugin spike', startedAt: new Date().toISOString() }), { mode: 0o600 }))
    console.log('DSH authenticated entry ready; private runtime.json saved. Business preparation runs inside plugin.')
  }
})
// In matrix runs the parent owns stdin. EOF asks the fixture to exit via appExit.
if (matrix) {
  process.stdin.once('end', () => child.stdin.end())
  process.stdin.resume()
  child.once('exit', () => process.stdin.pause())
}
const stop = () => child.kill('SIGTERM')
process.once('SIGINT', stop); process.once('SIGTERM', stop)
child.once('error', console.error)
child.once('exit', async code => { await writing; console.log(`DSH exited: ${code}`); process.exitCode = code ?? 1 })
