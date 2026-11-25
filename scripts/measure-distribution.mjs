import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join, resolve } from 'node:path'
import { release, tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { sampleResources } from '../lib/distribution/bootstrap/resources.js'
import { processTreeRss } from '../lib/distribution/resource-monitor.js'

const run = promisify(execFile)
const [archive, reportPath, artifacts] = process.argv.slice(2)
if (!archive || !reportPath) throw new Error('用法：npm run distribution:measure -- <入口 tgz> <报告 JSON> [本地资源目录]')
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('当前验收命令只验证 macOS Apple Silicon')
const tgz = resolve(archive)
const output = resolve(reportPath)
const directory = await mkdtemp(join(tmpdir(), 'huohuo-distribution-'))
const instance = join(directory, 'installation')
const cache = join(directory, 'npm-entry-cache')
const entryArgs = ['--yes', '--cache', cache, '--package', tgz, 'huohuo']
const env = { ...process.env, HUOHUO_PRIVATE_AUTH_HANDOFF: '0', DEEPSEEK_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex')
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const report = {
  status: 'running',
  startedAt: new Date().toISOString(),
  osRelease: release(),
  macOS: (await run('sw_vers', ['-productVersion'])).stdout.trim(),
  hardwareModel: (await run('/usr/sbin/sysctl', ['-n', 'hw.model'])).stdout.trim(),
  platform: process.platform, architecture: process.arch,
  node: process.versions.node, npm: (await run('npm', ['--version'])).stdout.trim(),
  entrySha256: await digest(tgz),
  network: { proxyConfigured: Boolean(env.HTTPS_PROXY || env.https_proxy), nodeEnvProxy: env.NODE_USE_ENV_PROXY === '1' },
  artifactTransport: artifacts ? 'verified-local-files' : 'https',
  sampleIntervalMs: 2000,
  runs: [],
}
console.log('隔离验收目录：' + directory)
const bytesOnDisk = async () => {
  const { stdout } = await run('du', ['-sk', directory], { timeout: 5000 })
  return Number(stdout.trim().split(/\s+/)[0]) * 1024
}
async function measure(mode) {
  const log = createWriteStream(join(directory, mode + '.log'), { mode: 0o600 })
  const baseline = await sampleResources([directory])
  const begin = performance.now()
  const child = spawn('npx', [...entryArgs, 'start', '--home', instance, '--no-open',
    ...(artifacts ? ['--artifacts', resolve(artifacts)] : [])],
    { cwd: directory, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let resolveReady, rejectReady
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  let isReady = false
  let finished = false
  const onLine = line => {
    const safe = line.replace(/([?&]token=)[^&\s]+/gi, '$1[redacted]')
    log.write(safe + '\n')
    if (/^火火：|^火火服务已启动/.test(safe)) console.log(safe)
    if (!isReady && safe.startsWith('火火服务已启动')) {
      isReady = true
      resolveReady(Math.round(performance.now() - begin))
    }
  }
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', onLine)
  const done = new Promise(resolve => {
    child.once('error', error => { rejectReady(error); resolve(1) })
    child.once('close', code => {
      finished = true
      log.end()
      if (!isReady) rejectReady(new Error(mode + ' 未就绪，请查看隔离目录日志'))
      resolve(code)
    })
  })
  const timer = setTimeout(() => rejectReady(new Error(mode + ' 超过 30 分钟')), 30 * 60 * 1000)
  const samples = []
  const sampler = (async () => {
    while (!finished) {
      const [resource, rss, disk] = await Promise.all([
        sampleResources([directory]), child.pid ? processTreeRss(child.pid) : null, bytesOnDisk().catch(() => null),
      ])
      samples.push({
        elapsedMs: Math.round(performance.now() - begin), availableMemoryBytes: resource.availableMemoryBytes,
        pressure: resource.pressure, availableDiskBytes: resource.disks[0]?.availableBytes ?? null,
        processTreeRssBytes: rss, allocatedBytes: disk,
      })
      await delay(2000)
    }
  })()
  try {
    const readyMs = await ready
    const record = await json(join(instance, 'installation.json'))
    if (record.status !== 'ready') throw new Error('安装记录未就绪')
    await run('npx', [...entryArgs, 'stop', '--home', instance], { env, cwd: directory, timeout: 30000 })
    if (await Promise.race([done, delay(15000, 'timeout', { ref: false })]) !== 0) throw new Error('实例未正常停止')
    const stagesMs = Object.fromEntries(Object.entries(record.stages).map(([name, stage]) =>
      [name, Date.parse(stage.endedAt) - Date.parse(stage.startedAt)]))
    report.release = { runtimeSha256: record.release.runtime.sha256, qualification: record.release.qualification }
    report.runs.push({
      mode, readyMs, stopped: true, stagesMs: mode === 'cold-install' ? stagesMs : undefined,
      baseline: { effectiveMemoryBytes: baseline.effectiveMemoryBytes, availableMemoryBytes: baseline.availableMemoryBytes,
        pressure: baseline.pressure, availableDiskBytes: baseline.disks[0]?.availableBytes },
      allocatedAfterStopBytes: await bytesOnDisk(), samples,
    })
    console.log(mode + ' 就绪耗时 ' + readyMs + ' ms，已正常停止')
  } finally {
    clearTimeout(timer)
    if (!finished && child.pid) {
      try { process.kill(-child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
      await Promise.race([done, delay(5000, undefined, { ref: false })])
      if (!finished) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      await done
    }
    await sampler
  }
}

await mkdir(dirname(output), { recursive: true })
try {
  await measure('cold-install')
  await measure('restart')
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = error.message
  throw error
} finally {
  await writeFile(output, JSON.stringify(report, null, 2) + '\n')
}
