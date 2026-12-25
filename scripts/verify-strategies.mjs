// One isolated run owns all temporary profiles, database files and loopback ports.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { checkSources } from './strategy-verification-source.mjs'
import { resolvePython } from '../runtime/python.mjs'
import {
  collectPictures,
  failureExcerpt,
  redact,
  results,
  save,
} from './strategy-verification-report.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const usage = 'npm run verify:strategies -- [--full] [--out <报告父目录>]'
if (args.includes('--help')) {
  console.log(
    usage +
      '\n默认检查、构建、运行策略测试和六组浏览器验收。--full 改跑全部 Node 和 Python 测试，并核对工作区、插件包及源码导出。',
  )
  process.exit(0)
}
let parent = join(root, 'artifacts/strategy-checks')
let full = false
while (args.length) {
  const arg = args.shift()
  if (arg === '--full') full = true
  else if (arg === '--out' && args[0] && !args[0].startsWith('-')) parent = resolve(args.shift())
  else throw Error(usage)
}
await mkdir(parent, { recursive: true })
const out = await mkdtemp(join(parent, new Date().toISOString().replaceAll(/[:.]/g, '-') + '-'))
const temp = await mkdtemp(join(tmpdir(), 'huohuo-strategy-'))
console.log('验收目录', out)
const report = {
  mode: full ? '全量' : '策略',
  started: new Date().toISOString(),
  steps: [],
  passed: false,
}
const env = {
  ...process.env,
  DSH_TELEMETRY_DISABLED: '1',
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONPATH: [join(root, 'sidecar'), root, join(root, 'tests')].join(delimiter),
}
for (const key of Object.keys(env)) {
  if (/^(HUOHUO_SMOKE_|DSH_HOME$|HUOHUO_ACTIVITY_EXTRA$)|(?:API_KEY|ACCESS_TOKEN)$/.test(key))
    delete env[key]
}
let stopped = false
let active
function cancel() {
  stopped = true
  active?.kill('SIGTERM')
}
process.on('SIGTERM', cancel)
process.on('SIGINT', cancel)

async function step(label, work) {
  if (stopped) throw Error('验收已中断')
  console.log('•', label)
  const start = Date.now()
  const item = { label, passed: false, checks: [], images: [] }
  report.steps.push(item)
  try {
    await work(item)
    if (stopped) throw Error('验收已中断')
    item.passed = true
    console.log(
      '  通过',
      item.summary ?? '',
      item.images.length ? item.images.length + ' 张实拍' : '',
    )
  } finally {
    item.seconds = Math.round((Date.now() - start) / 100) / 10
  }
}

async function run(program, argv, extra = {}, seconds = 600) {
  const child = spawn(program, argv, {
    cwd: root,
    env: { ...env, ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  active = child
  let log = ''
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    child.kill('SIGTERM')
  }, seconds * 1000)
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      log = (log + chunk).slice(-2_000_000)
    })
  }
  try {
    const code = await new Promise((ok, fail) => {
      child.once('error', fail)
      child.once('close', ok)
    })
    log = stripVTControlCharacters(log)
    if (stopped) throw Error('验收已中断')
    if (timedOut) throw Error('超过 ' + seconds + ' 秒，已停止')
    if (code !== 0) throw Error('退出码 ' + code + '\n' + failureExcerpt(log))
    return log
  } finally {
    clearTimeout(timeout)
    active = undefined
  }
}

// Hold both ports simultaneously so the OS cannot assign us the same port twice.
async function ports(numbers = [0, 0]) {
  const sockets = []
  try {
    for (const port of numbers) {
      const s = createServer()
      sockets.push(s)
      await new Promise((ok, fail) => s.once('error', fail).listen(port, '127.0.0.1', ok))
    }
    return sockets.map((s) => s.address().port)
  } finally {
    await Promise.all(
      sockets.filter((s) => s.listening).map((s) => new Promise((ok) => s.close(ok))),
    )
  }
}

async function browserSuite(id, label, flags, restart = false) {
  const dir = join(temp, id)
  await mkdir(dir)
  const [port, web] = await ports()
  const bundle = join(root, 'node_modules/@huohuo/chat-bundle-uat-' + web)
  if (
    await lstat(bundle).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
  )
    throw Error('临时插件名已占用，请重试')
  let instance
  try {
    for (const reuse of restart ? [false, true] : [false]) {
      await step(reuse ? '重启后读取原策略' : label, async (item) => {
        if (reuse) await rm(join(dir, 'runtime-stopped.json'))
        const before = new Set(await readdir(dir))
        let log
        try {
          log = await run(
            process.execPath,
            ['scripts/smoke-skills.mjs', ...flags],
            {
              HUOHUO_SMOKE_OUT: dir,
              HUOHUO_SMOKE_ISOLATED_BUNDLE: '1',
              HUOHUO_SMOKE_PORT: String(port),
              HUOHUO_SMOKE_WEB_PORT: String(web),
              HUOHUO_SMOKE_REUSE: reuse ? '1' : '0',
            },
            300,
          )
        } finally {
          item.images = await collectPictures(dir, out, id, before)
        }
        await ports([port, web])
        const state = JSON.parse(await readFile(join(dir, 'runtime.json'), 'utf8'))
        const done = JSON.parse(await readFile(join(dir, 'runtime-stopped.json'), 'utf8'))
        if (
          state.web !== web ||
          state.api !== port ||
          done.ports.join() !== [port, web].join() ||
          (reuse && state.instance !== instance)
        )
          throw Error('实例或停服记录不一致')
        instance = state.instance
        item.checks =
          id === 'mandate'
            ? JSON.parse(await readFile(join(dir, 'receipt-uat.json'), 'utf8')).checks
            : log
                .split(/\r?\n/)
                .filter((s) => /^(通过 |passed: |策略包浏览器验收通过)/.test(s))
                .map((s) => redact(s.replace(/^(通过 |passed: )/, '')))
        if (!item.images.length || !item.checks.length) throw Error('缺少浏览器实拍或断言记录')
        item.summary = item.checks.length + ' 组检查'
      })
    }
  } finally {
    const target = await realpath(join(dir, 'chat-bundle')).catch(() => null)
    if (
      target &&
      (await realpath(bundle).catch(() => null)) === target &&
      (await lstat(bundle)).isSymbolicLink()
    )
      await rm(bundle)
  }
}

async function verify() {
  await step('检查本地 Python 和浏览器', async (item) => {
    const venv = join(
      root,
      '.venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    )
    const python = await resolvePython({
      explicit: env.HUOHUO_PYTHON || (existsSync(venv) ? venv : undefined),
    })
    env.HUOHUO_PYTHON = python.executable
    env.HUOHUO_PLAYWRIGHT ||= import.meta.resolve('playwright-core')
    const { chromium } = await import(env.HUOHUO_PLAYWRIGHT)
    const browser = await chromium.launch(
      env.HUOHUO_BROWSER_PATH ? { executablePath: env.HUOHUO_BROWSER_PATH } : { channel: 'chrome' },
    )
    try {
      item.summary = 'Python ' + python.version + ' · Chrome ' + browser.version()
    } finally {
      await browser.close()
    }
  })
  for (const [task, label] of [
    ['check', '类型、工具和界面检查'],
    ['build', '构建应用'],
  ]) {
    await step(label, () =>
      env.npm_execpath
        ? run(process.execPath, [env.npm_execpath, 'run', task])
        : run('npm', ['run', task]),
    )
  }
  if (full) await checkSources(root, temp, step, run)
  const files = (await readdir(join(root, 'tests'))).sort()
  const node = files
    .filter((f) =>
      /^(?:.*strateg.*|progressive-skills|workspace-files|listed-investment|ui-editing)\.test\.(ts|mjs)$/.test(
        f,
      ),
    )
    .map((f) => (f.endsWith('.ts') ? 'lib/tests/' + f.replace(/\.ts$/, '.js') : 'tests/' + f))
  const python = files
    .filter((f) =>
      /^test_(?:strateg\w*|security_strategy|agreed_strategies|composable_sources|data_plane)\.py$/.test(
        f,
      ),
    )
    .map((f) => f.slice(0, -3))
  for (const [kind, selected] of [
    ['node', node],
    ['python', python],
  ]) {
    await step(
      (kind === 'node' ? 'Node' : 'Python') + (full ? ' 全量测试' : ' 策略测试'),
      async (item) => {
        if (!selected.length) throw Error('没有找到策略测试文件')
        const log = full
          ? await run(env.HUOHUO_PYTHON, ['scripts/run-ci-tests.py', kind], {}, 1800)
          : kind === 'node'
            ? await run(process.execPath, ['--test', ...node])
            : await run(env.HUOHUO_PYTHON, ['-m', 'unittest', '-q', ...python])
        item.summary = results(kind, log)
        if (kind === 'node')
          item.skipped = log
            .split(/\r?\n/)
            .filter((line) => line.includes(' # SKIP'))
            .map((line) => redact(line.replace(/^﹣ /, '').replace(/ ?\([\d.]+ms\) # SKIP.*$/, '')))
      },
    )
  }
  await browserSuite(
    'compose',
    '按股票、按板块与跨周期回测',
    ['--serve', '--composable', '--verify-ui'],
    true,
  )
  await browserSuite('chat', '自然语言回测与文件审批边界', ['--strategy-chat-uat'])
  await browserSuite('kit', '旧记录待绑定与策略包回测', ['--strategy-kit-uat'])
  await browserSuite('layout', '历史策略界面兼容（独立样本）', [
    '--serve',
    '--strategy',
    '--legacy-layout',
    '--verify-ui',
  ])
  await browserSuite('controls', 'DSH 浅色、深色与保存失败恢复', [
    '--serve',
    '--business',
    '--activity',
    '--dsh-controls',
    '--verify-ui',
  ])
  await browserSuite('mandate', '委托确认、提醒弹层与历史依据', ['--mandate-create-uat'])
}
try {
  await verify()
  report.passed = true
} catch (error) {
  process.exitCode = stopped ? 130 : 1
  console.error(
    '验收停止在',
    report.steps.at(-1)?.label ?? '准备阶段',
    '\n' + redact(error.message),
  )
} finally {
  try {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    report.passed = false
    process.exitCode = 1
    console.error('临时验收目录清理失败', temp)
  }
  await save(report, out)
  console.log('报告', join(out, 'index.html'))
}
