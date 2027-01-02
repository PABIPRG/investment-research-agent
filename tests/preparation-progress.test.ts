import test from 'node:test'
import assert from 'node:assert/strict'
import { PreparationTracker, preparationMetrics, preparationView, preparationFailure, pipLocalStepStalled, preparationStepTimeoutMs } from '../product/dsh-plugin/preparation-progress.js'
import { pipProgressRunner } from '../distribution/plugin-environment.js'
import { spawnSync } from 'node:child_process'
test('split output produces bounded public package progress without URLs or unknown names', () => {
  const t = new PreparationTracker('numpy==2.5.4\npydantic-core==2.41.4', 1000)
  t.feed('Collecting num', 'stdout', 2000)
  t.feed('py==2.5.4 (from /private/secret)\n  Downloading https://secret:password@host/numpy.whl\nProgress 1024 of 4096\n', 'stdout', 3000)
  t.feed('Progress 2048 of 4096\n', 'stdout', 4000)
  assert.equal(t.detail.package, 'numpy'); assert.equal(t.detail.fileBytes, 2048); assert.equal(t.detail.bytesPerSecond, 1024)
  assert.equal(preparationMetrics(t.detail, 3, 10000).at(-1), '等待下载数据')
  assert.doesNotMatch(JSON.stringify(t.detail), /secret|password|https/)
  t.feed('Collecting secret-token==1\n' + 'x'.repeat(100000), 'stderr', 5000)
  assert.equal(t.detail.package, 'numpy'); assert.ok(JSON.stringify(t).length < 3000)
})
test('retry, silence and download resumption are separate states; no invented total percentage', () => {
  const t = new PreparationTracker('numpy==1', 1000)
  t.feed('WARNING: Retrying (Retry(total=3)) after connection broken\n', 'stderr', 2000)
  assert.match(preparationView(t.detail, 3000).activity, /重试/)
  assert.match(preparationView(t.detail, 50000).notice, /仍可能在继续/)
  t.feed('Progress 100 of 200\n', 'stdout', 51000)
  assert.equal(t.detail.activity, 'downloading')
  assert.equal(preparationView(t.detail, 52000).elapsed, '已准备 0 分 51 秒')
  assert.equal(preparationView(t.detail, 120000).elapsed, '已准备 1 分 59 秒')
  assert.doesNotMatch(preparationView(t.detail).notice, /卡死|失败/)
  t.feed('WARNING: Retrying (Retry(total=2))\n', 'stderr', 53000)
  assert.equal(t.detail.fileTotalBytes, 200)
  assert.equal(preparationMetrics(t.detail, 3, 53000).at(-1), '等待重连')
})
test('pip launcher preserves hash isolation and supports both raw and older progress capabilities', () => {
  for (const choices of [['auto', 'off', 'raw'], ['auto', 'off']]) {
    const raw = choices.includes('raw')
    const setup = `import os,sys,types,runpy,json\nfrom pip._internal.cli import cmdoptions as m\nfrom pip._internal.operations import prepare\nfrom pip._internal.network import download\nvars(download).pop('response_chunks', None)\nm.progress_bar=lambda: types.SimpleNamespace(choices=${JSON.stringify(choices)})\n${raw ? 'm.resume_retries=True' : 'm.__dict__.pop("resume_retries", None)'}\nsys.argv=['runner','--isolated','install','--require-hashes','-r','fixed.lock']\nrunpy.run_module=lambda *a,**k: print(json.dumps([sys.argv, os.environ["PIP_CONFIG_FILE"] == os.devnull]))\n`
    const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setup + pipProgressRunner], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout.trim().split('\n').at(-1)!), [
      ['pip', '--isolated', 'install', '--require-hashes', '-r', 'fixed.lock', '--progress-bar=' + (raw ? 'raw' : 'off'),
        ...(raw ? ['--resume-retries=0'] : [])], true,
    ])
  }
})
test('pip samples small, cached and unknown-length responses while preserving their chunks', () => {
  const setup = `import types,runpy
from pip._internal.operations import prepare
from pip._internal.network import download
download.response_chunks = lambda response: iter((b'ab', b'cd'))
def simulate(*args, **kwargs):
 for length, cached in [('4', False), ('4', True), (None, False)]:
  response = types.SimpleNamespace(headers={'Content-Length': length}, from_cache=cached)
  assert list(download.response_chunks(response)) == [b'ab', b'cd']
runpy.run_module = simulate
`
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setup + pipProgressRunner], {encoding: 'utf8'})
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.stdout.trim().split(/\r?\n/).filter(line => line.startsWith('Huohuo transfer ')), [
    'Huohuo transfer 0 4 network receiving', 'Huohuo transfer 4 4 network complete',
    'Huohuo transfer 0 4 cache receiving', 'Huohuo transfer 4 4 cache complete',
    'Huohuo transfer 0 0 network receiving', 'Huohuo transfer 4 0 network complete',
  ])
})
test('preparation metrics keep every field and retain real byte counts across quiet polls', () => {
  const tracker = new PreparationTracker('numpy==1\nscipy==1', 1000)
  assert.deepEqual(preparationMetrics(undefined, undefined, 1000), ['待统计', '—', '—', '—', '暂无传输'])
  tracker.setDependencyPlan(['numpy', 'scipy'])
  tracker.feed('Huohuo dependency tracking active\r\nCollecting numpy==1\r\nHuohuo transfer 0 8192 network receiving\r\n', 'stdout', 1000)
  tracker.feed('Huohuo transfer 2048 8192 network receiving\n', 'stdout', 2000)
  assert.deepEqual(preparationMetrics(tracker.detail, 2, 2100), ['0 / 2', 'numpy', '8.0 KB', '2.0 KB（25%）', '2.0 KB/秒'])
  tracker.feed('other output\n', 'stdout', 8000)
  assert.deepEqual(preparationMetrics(tracker.detail, 2, 8000), ['0 / 2', 'numpy', '8.0 KB', '2.0 KB（25%）', '等待下载数据'])
  tracker.feed('Huohuo transfer 8192 8192 network complete\nHuohuo dependency prepared numpy\n', 'stdout', 8100)
  assert.deepEqual(preparationMetrics(tracker.detail, 2, 8100), ['1 / 2', 'numpy', '8.0 KB', '8.0 KB（100%）', '已下载'])
  tracker.feed('Collecting scipy==1\nHuohuo transfer 4 0 cache receiving\n', 'stdout', 8500)
  assert.deepEqual(preparationMetrics(tracker.detail, 2, 8500), ['1 / 2', 'scipy', '—', '4 B', '使用缓存'])
  tracker.feed('Huohuo transfer 4 0 cache complete\n', 'stdout', 8600)
  assert.deepEqual(preparationMetrics(tracker.detail, 2, 8600), ['1 / 2', 'scipy', '4 B', '4 B（100%）', '使用缓存'])
})
test('dependency progress counts verified planned packages and rolls back an unsuccessful source attempt', () => {
  const tracker = new PreparationTracker('build-tool==1\nnumpy==1\npydantic-core==1\ncached==1')
  tracker.setDependencyPlan(['build-tool', 'numpy', 'pydantic-core'])
  tracker.feed('Huohuo dependency prepared numpy\n', 'stdout')
  assert.equal(tracker.detail.dependenciesPrepared, undefined)
  tracker.feed('Huohuo dependency tracking active\n', 'stdout')
  assert.equal(tracker.detail.dependenciesPrepared, 0)
  tracker.feed('Huohuo dependency prepared build_tool\nHuohuo dependency prepared build-tool\n', 'stdout')
  assert.equal(tracker.detail.dependenciesPrepared, 1)
  tracker.commitDependencies()
  tracker.begin()
  tracker.feed('Huohuo dependency prepared cached\nHuohuo dependency prepared unknown\n', 'stdout')
  tracker.feed('Huohuo dependency prepared numpy\n', 'stderr')
  assert.equal(tracker.detail.dependenciesPrepared, 1)
  tracker.feed('Huohuo dependency tracking active\nHuohuo dependency prepared numpy\nCollecting pydantic-core==1\n', 'stdout')
  assert.equal(tracker.detail.dependenciesPrepared, 2)
  tracker.begin()
  assert.equal(tracker.detail.dependenciesPrepared, 1)
  tracker.feed('Huohuo dependency tracking active\nHuohuo dependency prepared numpy\nHuohuo dependency prepared pydantic.core', 'stdout')
  tracker.finish()
  tracker.commitDependencies()
  tracker.begin()
  assert.equal(tracker.detail.dependenciesPrepared, 3)
})
test('streaming or silent downloads have no preparation wall-clock limit; local work still has a watchdog', () => {
  const tracker = new PreparationTracker('numpy==1', 1)
  assert.equal(pipLocalStepStalled(tracker.detail, preparationStepTimeoutMs + 2), true)
  tracker.feed('Collecting numpy==1\n  Downloading numpy.whl\n', 'stdout', 2)
  assert.equal(pipLocalStepStalled(tracker.detail, preparationStepTimeoutMs + 3), false)
  tracker.feed('Installing collected packages: numpy\n', 'stdout', preparationStepTimeoutMs + 4)
  assert.equal(pipLocalStepStalled(tracker.detail, preparationStepTimeoutMs + 5), false)
  assert.equal(pipLocalStepStalled(tracker.detail, 2 * preparationStepTimeoutMs + 5), true)
})
test('traceback read timeouts and unavailable locked packages can trigger fallback', () => {
  const tracker = new PreparationTracker('numpy==1')
  tracker.feed('ERROR: Exception:\npip._vendor.urllib3.exceptions.ReadTimeoutError: HTTPSConnectionPool(host=secret): Read timed out.', 'stderr')
  tracker.finish()
  assert.equal(tracker.detail.failure, 'network')
  tracker.begin()
  tracker.feed('ERROR: Could not find a version that satisfies the requirement numpy==1\nERROR: No matching distribution found for numpy==1\n', 'stderr')
  assert.equal(tracker.detail.failure, 'missing-distribution')
  tracker.feed('ERROR: THESE PACKAGES DO NOT MATCH THE HASHES\nERROR: network connection failed\n', 'stderr')
  assert.equal(tracker.detail.failure, 'integrity')
})
test('command boundaries discard partial lines and old errors but retain attempt start', () => {
  const t = new PreparationTracker('numpy==1', 1000)
  t.feed('ERROR: THESE PACKAGES DO NOT MATCH THE HASHES\nCollect', 'stderr', 2000)
  assert.match(preparationFailure(t.detail), /摘要/)
  t.begin(3000); t.feed('ing numpy==1\n', 'stderr', 4000)
  assert.equal(t.detail.package, undefined); assert.equal(t.detail.failure, undefined); assert.equal(t.detail.startedAt, 1000)
  assert.match(preparationFailure(t.detail, true), /10 分钟/)
})
test('malformed byte counts are not shown as progress and raw errors remain private', () => {
  const t = new PreparationTracker('numpy==1', 1000)
  t.feed('Progress 900 of 1\nERROR: private-path secret-token\n', 'stderr', 2000)
  assert.equal(t.detail.fileBytes, undefined)
  assert.doesNotMatch(preparationFailure(t.detail), /secret|private-path/)
})
test('an unpinned transitive dependency reports an incomplete lock', () => {
  const tracker = new PreparationTracker('akshare==1.17.86')
  tracker.feed('ERROR: In --require-hashes mode, all requirements must have their versions pinned with ==. These do not:\n', 'stderr')
  tracker.feed('    py-mini-racer>=0.6.0 from https://private.example.invalid/pkg\n', 'stderr')
  assert.equal(tracker.detail.failure, 'incomplete-lock')
  assert.match(preparationFailure(tracker.detail), /依赖锁/)
  assert.doesNotMatch(preparationFailure(tracker.detail), /private|example/)
})
test('recognized installation failures expose only fixed recovery instructions', () => {
  for (const [output, expected] of [
    ['ERROR: No space left on device /private/secret', /磁盘空间不足/],
    ['ERROR: No matching distribution found for private-token', /平台/],
    ['ERROR: THESE PACKAGES DO NOT MATCH THE HASHES private-token', /摘要校验/],
    ['ERROR: SSL certificate failed https://secret:token@example.invalid', /连接失败/],
  ] as const) {
    const tracker = new PreparationTracker('numpy==1')
    tracker.feed(output + '\n', 'stderr')
    assert.match(preparationFailure(tracker.detail), expected)
    assert.doesNotMatch(preparationFailure(tracker.detail), /secret|private|example|token/)
  }
})
test('a clean EOF before Content-Length raises a download error and never reports completion', () => {
  const setup = `import types,runpy
from pip._internal.operations import prepare
from pip._internal.network import download
from pip._internal.exceptions import NetworkConnectionError
download.response_chunks = lambda response: iter((b'ab', b'cd'))
def simulate(*args, **kwargs):
 for cached in [False, True]:
  response = types.SimpleNamespace(headers={'Content-Length': '10'}, from_cache=cached)
  try:
   list(download.response_chunks(response))
  except NetworkConnectionError:
   pass
  else:
   raise AssertionError('short response was accepted')
runpy.run_module = simulate
`
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setup + pipProgressRunner], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Huohuo transfer 4 10 network incomplete/)
  assert.match(result.stdout, /Huohuo transfer 4 10 cache incomplete/)
  assert.doesNotMatch(result.stdout, / complete/)
})
test('truncation triggers source recovery but a genuine integrity failure remains fatal', () => {
  const tracker = new PreparationTracker('akracer==0.0.14')
  tracker.feed('Huohuo transfer 3227648 10076442 network incomplete\n', 'stdout')
  tracker.feed('ERROR: Incomplete dependency download: connection ended before Content-Length\n', 'stderr')
  assert.equal(tracker.detail.failure, 'incomplete-download')
  assert.equal(tracker.detail.fileComplete, false)
  tracker.feed('ERROR: THESE PACKAGES DO NOT MATCH THE HASHES\n', 'stderr')
  assert.equal(tracker.detail.failure, 'integrity')
  tracker.feed('Huohuo transfer 3 10 network incomplete\n', 'stdout')
  assert.equal(tracker.detail.failure, 'integrity')
})

test('installed dependencies show completion instead of stale download activity and notices', () => {
  const detail = { startedAt: 1000, lastActivityAt: 1000, activity: 'downloading' as const, dependenciesPrepared: 43, package: 'yarl', bytesPerSecond: 1024 }
  const view = preparationView(detail, 70000, true, 43)
  assert.equal(view.activity, '依赖已安装完成（43/43）')
  assert.equal(view.notice, '')
  assert.ok(view.elapsed)
  assert.equal(preparationView(detail, 70000, true).activity, '依赖已安装完成')
  assert.equal(preparationView(undefined, 70000, true, 0).activity, '依赖已安装完成（0/0）')
  // A count alone is not installation success: pip can still fail after preparing files.
  assert.equal(preparationView(detail, 70000).activity, '正在下载')
})

test('preparation identifies first install, upgrade and ordinary startup, with separate installed-file and download-cache reuse', () => {
  const detail = { startedAt: 1000, lastActivityAt: 1000, activity: 'downloading' as const, fileFromCache: true }
  const initial = preparationView(detail, 2000, false, 49, { mode: 'install' })
  assert.equal(initial.title, '首次安装火火')
  assert.match(initial.notice, /首次安装/)
  const upgrade = preparationView(detail, 2000, false, 4, { mode: 'upgrade', reused: 45 })
  assert.equal(upgrade.title, '正在补齐新版火火的依赖')
  assert.match(upgrade.notice, /已复用 45 个依赖，需准备 4 个.*本地缓存/)
  assert.doesNotMatch(upgrade.notice, /首次/)
  assert.equal(upgrade.activity, '正在读取下载缓存')
  const finished = preparationView(detail, 3000, true, 4, { mode: 'upgrade', reused: 45 })
  assert.equal(finished.notice, '已复用 45 个依赖。')
  assert.equal(finished.activity, '本次依赖已准备完成（4/4）')
  const startup = preparationView(undefined, 2000, false, undefined, { mode: 'startup' })
  assert.equal(startup.title, '正在启动火火')
  assert.match(startup.notice, /检查已有环境/)
  assert.doesNotMatch(preparationView(undefined).notice, /首次/)
  const repair = preparationView(undefined, 2000, false, undefined, { mode: 'repair' })
  assert.equal(repair.title, '正在修复火火运行环境')
  assert.match(repair.notice, /补齐.*业务数据保留/)
  assert.doesNotMatch(repair.notice, /首次|升级/)
  assert.doesNotMatch(preparationView(undefined, 2000, false, 0, { mode: 'upgrade', reused: 49 }).notice, /需准备 0/)
})
