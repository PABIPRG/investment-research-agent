// Run one candidate against isolated npm installations. The version list is test
// coverage only. Failures are per case and never change the product's policy.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'
import { dshVersion, testedDshVersions } from '../runtime/dsh-compatibility.mjs'
import { npmCommand } from '../runtime/npm.mjs'

const source = resolve(import.meta.dirname, '..')
const npm = npmCommand()
const exec = promisify(execFile)
const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const digest = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
const defaults = [
  '0.1.7-rc.2',
  '0.2.1-rc.1',
  '0.2.1-rc.2',
  '0.2.2-rc.5',
  '0.3.0-rc.4',
  '0.3.0-rc.5',
  '0.4.0-alpha.1',
]

export function matrixOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      versions: { type: 'string' },
      jobs: { type: 'string', default: '2' },
      full: { type: 'boolean' },
      'package-report': { type: 'string' },
      'python-env': { type: 'string' },
    },
  })
  const versions =
    values.versions === 'tested' ? testedDshVersions : (values.versions?.split(',') ?? defaults)
  const jobs = Number(values.jobs)
  assert.ok(Number.isSafeInteger(jobs) && jobs > 0, '--jobs 需要正整数')
  assert.ok(!values['python-env'] || values.full, '--python-env 仅用于 --full')
  assert.ok(
    versions.every((v) => dshVersion(v) === v || ['latest', 'next', 'alpha'].includes(v)),
    '--versions 需要用逗号分隔的版本号、npm 标签或 tested',
  )
  return {
    versions: [...new Set(versions)],
    jobs,
    full: !!values.full,
    report: values['package-report'],
    pythonEnv: values['python-env'],
  }
}

function collectWarnings(row, output) {
  for (const line of output.split('\n')) {
    const warning = line.includes('[兼容性提示]')
      ? '宿主接口差异'
      : !line.includes('[版本提示]')
        ? undefined
        : line.includes('Node.js')
          ? 'Node.js 版本提示'
          : line.includes('尚未验证')
            ? '未验证的 DSH 版本'
            : 'DSH 版本提示'
    if (warning && !row.warnings.includes(warning)) row.warnings.push(warning)
  }
}

// Keep the report independent of completion order. Never copy child output,
// launch addresses, paths or raw exceptions into the shareable result.
export async function runMatrix({ versions, jobs }, verify) {
  const rows = versions.map((requested) => ({ requested, status: 'pending', warnings: [] }))
  const pending = rows.values()
  await Promise.all(
    Array.from({ length: Math.min(jobs, rows.length) }, async () => {
      for (const row of pending) {
        try {
          await verify(row)
          row.status = 'passed'
        } catch (error) {
          row.status = 'failed'
          row.reason =
            error.code === 'ENOENT'
              ? '未找到命令或文件'
              : error.killed
                ? '超时'
                : error.code === 'ERR_ASSERTION'
                  ? '校验未通过'
                  : (String(error.stderr ?? '').match(
                      /\b(?:ETARGET|EAI_AGAIN|ENOTFOUND|ECONNRESET|ENOSPC|EACCES|ETIMEDOUT|EINTEGRITY|E404)\b/,
                    )?.[0] ?? '执行未完成')
        }
      }
    }),
  )
  return rows
}

async function candidate(report, output) {
  if (!report) {
    const dir = join(output, 'package')
    await exec(npm.command, [...npm.prefix, 'run', 'plugin:pack', '--', dir], {
      cwd: source,
      maxBuffer: 8 * 1024 * 1024,
    })
    report = join(dir, 'package-report.json')
  }
  const pkg = await json(report)
  assert.equal(pkg.name, '@pab-iprg/huohuo-dsh')
  assert.equal(await digest(pkg.tarball), pkg.sha256, '打包记录与实际文件不符')
  return pkg
}

async function session(row, env, run, restart) {
  const root = env.HUOHUO_SPIKE_ROOT,
    out = join(root, 'native')
  const old = restart ? await json(join(root, 'runtime.json')) : undefined
  row.stage = restart ? '重启' : '启动'
  const child = spawn(process.execPath, ['scripts/single-plugin-spike.mjs'], {
    cwd: source,
    env,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  let exited = false
  const closed = new Promise((resolve) => {
    child.once('error', () => {
      exited = true
      resolve(1)
    })
    child.once('close', (code) => {
      exited = true
      resolve(code)
    })
  })
  try {
    const until = Date.now() + 15 * 60 * 1000
    let runtime
    while (Date.now() < until) {
      if (exited) throw Error('DSH exited')
      const current = await json(join(root, 'runtime.json')).catch(() => null)
      if (current && current.pid !== old?.pid) {
        assert.equal(current.environment, 'controlled local single-plugin spike')
        assert.equal(current.instance, join(env.DSH_HOME, 'profiles/huohuo/huohuo-data'))
        const state = await json(join(current.instance, 'status.json')).catch(() => null)
        if (state?.status === 'failed') throw Error('Preparation failed')
        if (state?.status === 'ready') {
          runtime = current
          break
        }
      }
      await delay(300)
    }
    assert.ok(runtime, 'DSH 未就绪')
    const url = new URL(runtime.launchUrl)
    assert.equal(url.origin, 'http://127.0.0.1:' + url.port)
    assert.ok(url.searchParams.get('token'))
    await mkdir(out, { recursive: true, mode: 0o700 })
    await writeFile(
      join(out, 'runtime.json'),
      JSON.stringify({
        ...runtime,
        model: 'controlled',
        provider: 'synthetic',
        web: Number(url.port),
      }),
      { mode: 0o600 },
    )
    row.stage = restart ? '重启后核对历史卡片和授权' : '浏览器认证、聊天和文件交付'
    const result = join(out, restart ? 'native-restart.json' : 'native.json')
    let report
    try {
      await run(process.execPath, ['scripts/uat-native-files.mjs'], {
        ...env,
        HUOHUO_SMOKE_OUT: out,
        HUOHUO_SMOKE_REUSE: restart ? '1' : '0',
      })
    } finally {
      report = await json(result).catch(() => undefined)
      row[restart ? 'historyChecks' : 'fileChecks'] = report?.checks.length ?? 0
    }
    assert.equal(report?.status, 'passed')
    row.stage = restart ? '重启后核对身份、结果和证据' : '受控研究'
    await run(process.execPath, [
      'scripts/verify-single-plugin.mjs',
      ...(restart ? ['--restart'] : []),
    ])
    const research = await json(
      join(root, restart ? 'restart-evidence.json' : 'research-evidence.json'),
    )
    assert.ok(research.passed)
    if (!restart) {
      row.events = research.event_count
      row.evidence = research.evidence_count
      row.stage = '策略工具权限'
      await run(process.execPath, ['scripts/verify-single-plugin-strategy.mjs'])
    } else assert.equal(research.event_count, row.events)
  } finally {
    child.stdin.end()
    const code = await closed
    collectWarnings(row, await readFile(join(root, 'web.log'), 'utf8').catch(() => ''))
    assert.equal(code, 0, 'DSH 未正常退出')
  }
}

async function verify(row, pkg, settings) {
  const directory = await mkdtemp(join(tmpdir(), 'huohuo-dsh-'))
  // The consumer verifier accepts short, isolated /tmp/huohuo-* roots. Keep
  // all content in the caller's temporary volume even with a long TMPDIR.
  const root =
    settings.full && !/^\/(?:private\/)?tmp\/huohuo-[^/]+$/.test(directory)
      ? '/tmp/huohuo-' + randomUUID()
      : directory
  if (root !== directory) await symlink(directory, root, 'dir')
  try {
    const home = join(root, 'home'),
      host = join(root, 'host'),
      tarball = join(root, 'candidate.tgz')
    await mkdir(home, { mode: 0o700 })
    await copyFile(pkg.tarball, tarball)
    assert.equal(await digest(tarball), pkg.sha256)
    const env = {
      HOME: home,
      DSH_HOME: join(root, 'dsh'),
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      PATH: join(host, 'node_modules/.bin') + delimiter + process.env.PATH,
      DSH_TELEMETRY_DISABLED: '1',
      npm_config_cache: process.env.npm_config_cache,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_prefer_offline: dshVersion(row.requested) ? 'true' : 'false',
      npm_config_fetch_retries: '1',
      HUOHUO_SPIKE_ROOT: root,
      HUOHUO_SPIKE_PROFILE: 'huohuo',
      HUOHUO_SPIKE_WEB_PORT: '0',
      HUOHUO_SPIKE_MATRIX: '1',
      HUOHUO_PLUGIN_BASE_PYTHON: process.env.HUOHUO_PLUGIN_BASE_PYTHON,
      HUOHUO_PLAYWRIGHT: process.env.HUOHUO_PLAYWRIGHT,
      HUOHUO_BROWSER_PATH: process.env.HUOHUO_BROWSER_PATH,
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
    }
    const run = (command, args, childEnv = env) =>
      exec(command, args, {
        env: childEnv,
        cwd: command === npm.command ? home : source,
        timeout: 300000,
        maxBuffer: 4 * 1024 * 1024,
      })
    row.stage = '安装 DSH'
    await run(npm.command, [
      ...npm.prefix,
      'install',
      '--prefix',
      host,
      '--ignore-scripts',
      '--no-package-lock',
      '@deepseek-ai/dsh@' + row.requested,
    ])
    const installedHost = await json(join(host, 'node_modules/@deepseek-ai/dsh/package.json'))
    row.dsh = dshVersion(installedHost.version)
    if (dshVersion(row.requested)) assert.equal(row.dsh, row.requested, '安装的宿主与试验目标不同')
    const profile = join(env.DSH_HOME, 'profiles/huohuo')
    const manifest = join(profile, 'node_modules', pkg.name, 'package.json')
    let snapshot
    const data = join(profile, 'huohuo-data')
    for (const stage of ['首次安装', '重复安装']) {
      row.stage = stage
      const { stdout } = await run(npm.command, [
        ...npm.prefix,
        'exec',
        '--yes',
        '--',
        'file:' + tarball,
        'setup',
        '--tarball',
        tarball,
      ])
      collectWarnings(row, stdout)
      const plugin = await json(manifest)
      assert.equal(plugin.version, pkg.version)
      assert.equal(plugin.name, pkg.name)
      if (plugin.huohuo?.profileUpdate === 1) {
        const slots = await readdir(join(data, 'environments'))
        assert.equal(slots.length, 1)
        assert.match(slots[0], /^[a-f0-9]{64}$/)
        assert.equal(
          (await json(join(data, 'environments', slots[0], 'complete.json'))).key,
          slots[0],
        )
        for (const file of ['active-release.json', 'instance.json', 'business.sqlite3'])
          assert.ok(!existsSync(join(data, file)), '安装不应激活业务实例')
        row.preparedDuringSetup = true
      }
      assert.ok(!existsSync(join(env.DSH_HOME, 'profiles/web')))
      assert.ok(!existsSync(join(profile, 'node_modules/@deepseek-ai/dsh')))
      const current = await Promise.all(
        [manifest, join(profile, 'package.json'), join(profile, 'cordis.patch.yml')].map(digest),
      )
      if (snapshot) assert.deepEqual(current, snapshot)
      snapshot = current
    }
    if (settings.full) {
      // Never overlay a preflighted venv with scripts pointing to a different profile.
      if (settings.pythonEnv && !row.preparedDuringSetup) {
        row.stage = '复制受控测试的 Python 环境'
        const key = basename(settings.pythonEnv)
        assert.match(key, /^[a-f0-9]{64}$/)
        assert.equal((await json(join(settings.pythonEnv, 'complete.json'))).key, key)
        await cp(settings.pythonEnv, join(profile, 'huohuo-data/environments', key), {
          recursive: true,
          verbatimSymlinks: true,
        })
        row.seeded = true
      }
      await session(row, env, run, false)
      await session(row, env, run, true)
    }
    row.stage = '完成'
  } finally {
    if (root !== directory && (await readlink(root)) === directory) await unlink(root)
    await rm(directory, { recursive: true, force: true })
  }
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(
      'npm run test:dsh-matrix -- [--versions 0.3.0-rc.5,latest,next,alpha | tested] [--jobs 2] [--full] [--package-report <file>] [--python-env <dir>]',
    )
    return
  }
  const options = matrixOptions(process.argv.slice(2))
  const base = process.env.AGENT_REPORT_DIR ?? join(source, 'artifacts')
  await mkdir(base, { recursive: true, mode: 0o700 })
  const output = await mkdtemp(join(base, 'dsh-matrix-'))
  const pkg = await candidate(options.report, output)
  if (options.full) {
    assert.ok(existsSync(join(source, 'lib/tests/dsh-matrix-model.js')), '请先构建受控测试模型')
    await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
  }
  const rows = await runMatrix(options, async (row) => {
    console.log(row.requested, '开始')
    try {
      await verify(row, pkg, options)
    } finally {
      console.log(row.requested, row.stage, row.warnings.join('，'))
    }
  })
  const path = join(output, 'matrix.json')
  await writeFile(
    path,
    JSON.stringify(
      {
        version: pkg.version,
        sha256: pkg.sha256,
        node: process.versions.node,
        platform: process.platform + '-' + process.arch,
        full: options.full,
        seeded: rows.some((row) => row.seeded),
        rows,
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  )
  console.table(rows.map((row) => ({ ...row, warnings: row.warnings.join('，') })))
  console.log('报告', path)
  if (rows.some((row) => row.status === 'failed')) process.exitCode = 1
}

if (import.meta.main) await main()
