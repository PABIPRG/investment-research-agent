import test from 'node:test'
import assert from 'node:assert/strict'
import { PreparationTracker, preparationView, preparationFailure } from '../product/dsh-plugin/preparation-progress.js'
import { pipProgressRunner } from '../distribution/plugin-environment.js'
import { spawnSync } from 'node:child_process'
test('split output produces bounded public package progress without URLs or unknown names', () => {
  const t = new PreparationTracker('numpy==2.5.4\npydantic-core==2.41.4', 1000)
  t.feed('Collecting num', 'stdout', 2000)
  t.feed('py==2.5.4 (from /private/secret)\n  Downloading https://secret:password@host/numpy.whl\nProgress 1024 of 4096\n', 'stdout', 3000)
  t.feed('Progress 2048 of 4096\n', 'stdout', 4000)
  assert.equal(t.detail.package, 'numpy'); assert.equal(t.detail.fileBytes, 2048); assert.equal(t.detail.bytesPerSecond, 1024)
  assert.doesNotMatch(preparationView(t.detail, 10000).transfer ?? '', /秒/)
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
  assert.equal(t.detail.activity, 'downloading'); assert.match(preparationView(t.detail, 52000).elapsed, /刚刚/)
  assert.doesNotMatch(preparationView(t.detail).notice, /卡死|失败/)
  t.feed('WARNING: Retrying (Retry(total=2))\n', 'stderr', 53000)
  assert.equal(t.detail.fileTotalBytes, undefined)
})
test('pip launcher preserves hash isolation and supports both raw and older progress capabilities', () => {
  for (const choices of [['auto', 'off', 'raw'], ['auto', 'off']]) {
    const setup = `import sys,types,runpy,json\nm=types.ModuleType('pip._internal.cli.cmdoptions')\nm.progress_bar=lambda: types.SimpleNamespace(choices=${JSON.stringify(choices)})\nsys.modules['pip._internal.cli.cmdoptions']=m\nsys.argv=['runner','--isolated','install','--require-hashes','-r','fixed.lock']\nrunpy.run_module=lambda *a,**k: print(json.dumps(sys.argv))\n`
    const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setup + pipProgressRunner], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), ['pip', '--isolated', 'install', '--require-hashes', '-r', 'fixed.lock', '--progress-bar=' + (choices.includes('raw') ? 'raw' : 'off')])
  }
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
