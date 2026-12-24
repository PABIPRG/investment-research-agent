import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  collectPictures,
  failureExcerpt,
  redact,
  results,
  save,
} from '../scripts/strategy-verification-report.mjs'

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'strategy-reporter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('汇总两批 Node 输出与 Python 跳过数，拒绝将空输出判为通过', () => {
  assert.equal(
    results('node', 'ℹ pass 21\nℹ skipped 1\n# pass 3\n# skipped 0\n'),
    '24 项通过 · 1 项跳过',
  )
  assert.equal(results('python', 'Ran 42 tests in 2s\nOK (skipped=2)\n'), '40 项通过 · 2 项跳过')
  assert.throws(() => results('node', ''), /通过数/)
  assert.throws(() => results('python', 'Ran 0 tests in 0s'), /通过数/)
})

test('全量测试失败时列出原断言，长文件清单不挤占诊断', () => {
  const log =
    'passed\n'.repeat(2000) +
    'AssertionError: 股票范围 ?token=example-secret\n' +
    'Traceback (most recent call last):\nsubprocess.CalledProcessError: ' +
    'PosixPath(lib/tests/long.js)'.repeat(500)
  const excerpt = failureExcerpt(log)
  assert.match(excerpt, /AssertionError: 股票范围/)
  assert.doesNotMatch(excerpt, /PosixPath|example-secret/)
  assert.ok(excerpt.length <= 4000)
})
test('只收录本步骤的实拍，拒绝写入实例文件和认证值', async (t) => {
  const dir = await temp(t)
  const out = join(dir, 'result')
  await mkdir(out)
  for (const file of [
    'runtime.json',
    'instance.json',
    'api.log',
    'old.png',
    'strategy-inventory.png',
  ])
    await writeFile(join(dir, file), 'fixture')
  const images = await collectPictures(dir, out, 'compose', new Set(['old.png']))
  assert.deepEqual(await readdir(join(out, 'compose')), ['strategy-inventory.png'])
  const sensitive =
    '?token=do-not-keep Authorization: Bearer session-test "user_token":"private-test"'
  assert.doesNotMatch(redact(sensitive), /do-not-keep|session-test|private-test/)
  const step = {
    label: '检查页面',
    checks: ['<script>bad()</script> ' + sensitive],
    images,
    seconds: 1,
    passed: true,
  }
  await save({ mode: '策略', started: new Date().toISOString(), steps: [step], passed: true }, out)
  for (const name of ['report.json', 'index.html']) {
    const body = await readFile(join(out, name), 'utf8')
    assert.doesNotMatch(body, /do-not-keep|session-test|private-test/)
    assert.match(body, /strategy-inventory.png/)
    if (name === 'index.html') assert.doesNotMatch(body, /<script>bad/)
  }
})

test('缺少指定解释器时立即失败，保留报告且不触碰传入的用户实例', async (t) => {
  const dir = await temp(t)
  const marker = join(dir, 'existing')
  await mkdir(marker)
  await writeFile(join(marker, 'runtime.json'), 'user data')
  const result = spawnSync(
    process.execPath,
    ['scripts/verify-strategies.mjs', '--out', join(dir, 'reports')],
    {
      env: {
        ...process.env,
        HUOHUO_PYTHON: join(dir, 'unavailable'),
        HUOHUO_SMOKE_REUSE: '1',
        HUOHUO_SMOKE_OUT: marker,
      },
      encoding: 'utf8',
      timeout: 12000,
    },
  )
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /验收停止在/)
  const [name] = await readdir(join(dir, 'reports'))
  const output = join(dir, 'reports', name)
  const report = JSON.parse(await readFile(join(output, 'report.json'), 'utf8'))
  assert.equal(report.passed, false)
  assert.equal(report.steps.length, 1)
  assert.equal(report.steps[0].passed, false)
  assert.deepEqual((await readdir(output)).sort(), ['index.html', 'report.json'])
  assert.equal(await readFile(join(marker, 'runtime.json'), 'utf8'), 'user data')
})
