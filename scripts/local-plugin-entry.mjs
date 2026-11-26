// Local controlled acceptance kit; not an independent Huohuo product installer.
import { readFile, writeFile, mkdir, copyFile, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { dirname, join, resolve, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'

const kit = dirname(fileURLToPath(import.meta.url))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"

export function isolatedEnvironment(root, options = {}) {
  const home = join(root, 'home')
  return {
    PATH: [join(root, 'host/node_modules/.bin'), dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
    HOME: home, TMPDIR: join(root, 'tmp'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', BASH_SILENCE_DEPRECATION_WARNING: '1',
    DSH_HOME: join(root, 'dsh'), DSH_TELEMETRY_DISABLED: '1',
    NPM_CONFIG_USERCONFIG: join(home, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: join(home, 'global.npmrc'),
    NPM_CONFIG_CACHE: join(root, 'npm-cache'), NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org',
    PIP_CONFIG_FILE: '/dev/null', PIP_CACHE_DIR: join(root, 'pip-cache'),
    HUOHUO_ROOT: root, HUOHUO_PORT: String(options.port), HUOHUO_CANDIDATE: join(root, 'candidate.tgz'),
    HUOHUO_PLUGIN_TEST_SIDECAR: join(root, 'controlled-sidecar.py'),
    HUOHUO_PLUGIN_PROOF: join(root, 'host-model-proof.jsonl'),
    ...(options.python ? { HUOHUO_PLUGIN_BASE_PYTHON: options.python } : { HUOHUO_PLUGIN_MANAGED_PYTHON: '1' }),
  }
}

export async function prepare(root, options, directory = kit) {
  if (!['darwin', 'linux'].includes(process.platform)) throw Error('本地验收入口目前只支持 macOS/Linux；Windows 入口尚未验收。')
  if (!/^v(?:24|26)\./.test(process.version) || (process.versions.node.startsWith('24.') && Number(process.versions.node.split('.')[1]) < 8)) throw Error('请先安装 Node 24.8+（24.x）或 26.x。')
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) throw Error('端口须为 1024–65535。')
  if (!root.startsWith('/private/tmp/huohuo-') && !root.startsWith('/tmp/huohuo-')) throw Error('受控验收目录须为 /private/tmp/huohuo-* 或 /tmp/huohuo-*，不能指向已有 DSH。')
  const manifest = await json(join(directory, 'manifest.json'))
  if (manifest.format !== 1 || manifest.controlled !== true || JSON.stringify(Object.keys(manifest.files ?? {}).sort()) !== JSON.stringify(['candidate.tgz', 'controlled-model.mjs', 'controlled-sidecar.py', 'entry.mjs'])) throw Error('不是完整的受控验收包。')
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (name.includes('/') || name.includes('\\') || name === '..' || hash(await readFile(join(directory, name))) !== digest) throw Error('验收包校验失败：' + name)
  }
  const identity = { kind: 'huohuo-controlled-install-v1', kit: hash(JSON.stringify(manifest)), root, port: options.port, python: options.python ?? null }
  try { await mkdir(root, { mode: 0o700 }) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    const previous = await json(join(root, 'acceptance.json')).catch(() => null)
    if (JSON.stringify(previous) !== JSON.stringify(identity)) throw Error('目标目录已存在且不是同一验收配置；请选择全新目录，不会覆盖或接管。')
  }
  if (await realpath(root) !== root.replace(/^\/tmp\//, process.platform === 'darwin' ? '/private/tmp/' : '/tmp/')) throw Error('验收根目录不能通过符号链接指向其他位置。')
  for (const path of ['home', 'tmp', 'host', 'dsh']) await mkdir(join(root, path), { recursive: true, mode: 0o700 })
  await writeFile(join(root, 'acceptance.json'), JSON.stringify(identity), { mode: 0o600 })
  for (const file of ['user.npmrc', 'global.npmrc']) await writeFile(join(root, 'home', file), '', { mode: 0o600 })
  await copyFile(join(directory, 'candidate.tgz'), join(root, 'candidate.tgz'))
  await copyFile(join(directory, 'controlled-model.mjs'), join(root, 'host/controlled-model.mjs'))
  await copyFile(join(directory, 'controlled-sidecar.py'), join(root, 'controlled-sidecar.py'))
  await writeFile(join(root, 'controlled.patch.yml'), `- id: ui-settings-models
  config:
    credentialOnboarding: false
- id: llm-deepseek
  disabled: true
- id: llm-deepseek-account
  disabled: true
- id: llm-pi-ai
  disabled: true
- id: agent-default-model
  config:
    provider: single-plugin-fixture
    model: controlled-host
- insert:
    - id: single-plugin-fixture
      name: ${JSON.stringify(join(root, 'host/controlled-model.mjs'))}
`, { mode: 0o600 })
  return isolatedEnvironment(root, options)
}

export async function run(command, args, root, env) {
  await new Promise((ok, fail) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' })
    // Interactive foreground children receive Ctrl+C directly; forward termination
    // from a non-interactive owner without starting a detached/background service.
    let cancelled = false
    const stop = () => { cancelled = true; child.kill('SIGTERM') }
    const interrupt = () => { cancelled = true; child.kill('SIGINT') }
    process.once('SIGTERM', stop); process.once('SIGINT', interrupt)
    const clean = () => { process.off('SIGTERM', stop); process.off('SIGINT', interrupt) }
    child.once('error', error => { clean(); fail(error) })
    child.once('exit', (code, signal) => { clean(); code === 0 && !cancelled ? ok() : fail(Error(`${command} ${cancelled ? '已中断' : '未完成'}（${code ?? signal}）；目录保留，可修正后重试。`)) })
  })
}

async function main() {
  const [action, ...args] = process.argv.slice(2)
  if (!['shell', 'install', 'start', 'prepare'].includes(action) || args.length % 2) throw Error('用法：node entry.mjs shell|install|start|prepare --root /private/tmp/huohuo-名字 --port 19301 [--python /绝对路径/python3.13]')
  const values = Object.fromEntries(Array.from({ length: args.length / 2 }, (_, i) => [args[i * 2], args[i * 2 + 1]]))
  if (Object.keys(values).some(key => !['--root', '--port', '--python'].includes(key)) || !values['--root'] || !values['--port']) throw Error('需要明确 --root 与 --port；不接受其他参数。')
  const root = resolve(values['--root']), options = { port: Number(values['--port']), python: values['--python'] }
  if (options.python && !options.python.startsWith('/')) throw Error('--python 必须为绝对路径。')
  const env = await prepare(root, options)
  const host = join(root, 'host/node_modules/@deepseek-ai/dsh/lib/bin.js')
  const start = ['--profile', 'web', '--patch', join(root, 'controlled.patch.yml'), '--host', '127.0.0.1', '--port', String(options.port), '--no-open']
  console.log(`受控验收目录：${root}\n模型与资料均为合成回放；无真实模型、真实通知。首次业务准备可能下载校验过的 Python 和依赖。`)
  if (action === 'prepare') return
  if (action === 'shell') {
    const rc = join(root, 'shell.rc')
    await writeFile(rc, `PS1='(火火受控安装) \\w $ '\ncd ${quote(root)}\n`, { mode: 0o600 })
    console.log('已进入独立安装终端；依次执行文档中的 npm、dsh plugin、dsh 启动命令。exit 返回原终端。')
    await run('/bin/bash', ['--noprofile', '--rcfile', rc, '-i'], root, env)
  } else {
    if (action === 'install') {
      console.log('1/3 从官方 npm 注册表安装 DSH 0.2.1-rc.2 与 pnpm 10.20.0')
      await run('npm', ['install', '--prefix', join(root, 'host'), '--ignore-scripts', '--no-audit', '--no-fund', '@deepseek-ai/dsh@0.2.1-rc.2', 'pnpm@10.20.0'], root, env)
      console.log('2/3 由 DSH 原生包管理安装本地火火候选')
      await run(process.execPath, [host, 'plugin', '--profile', 'web', 'add', join(root, 'candidate.tgz')], root, env)
    }
    console.log('3/3 启动 DSH。打开下方完整带 token 地址；Ctrl+C 停止，业务数据保留。')
    await run(process.execPath, [host, ...start], root, env)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1 })
