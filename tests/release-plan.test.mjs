import test from 'node:test'
import assert from 'node:assert/strict'
import {
  packageName,
  operations,
  validateVersion,
  planRelease,
  checkGates,
  compareVersions,
} from '../scripts/release-plan.mjs'

const before = '0.1.0-preview.60',
  version = '0.1.0'
const repository = 'owner/repo',
  source = 'a'.repeat(40)
const meta = (latest = before, next = before, preview = before) => ({
  name: packageName,
  'dist-tags': { latest, preview, next },
  versions: Object.fromEntries([latest, preview, next].map((v) => [v, { version: v }])),
})
const plan = (mode, value = version, data = meta()) =>
  planRelease({ operation: operations[mode], version: value, ref: 'refs/heads/main', data })

test('only one explicit release action from main, default rehearsal needs no external state', () => {
  assert.equal(Object.keys(operations)[0], 'dry')
  for (const v of [version, '0.2.0-preview.1']) {
    const x = plan('dry', v, null)
    assert.equal(x.build, true)
    assert.equal(x.publish, false)
    assert.equal(x.formal, false)
    assert.equal(x.promote, '')
  }
  for (const ref of ['refs/heads/pr', 'refs/tags/main', undefined])
    assert.throws(
      () => planRelease({ operation: operations.stable, version, ref, data: meta() }),
      /main/,
    )
  for (const action of ['release', '__proto__', '', false, null, undefined])
    assert.throws(
      () => planRelease({ operation: action, version, ref: 'refs/heads/main', data: meta() }),
      /操作/,
    )
})

test('strict versions, correct ordering and no cross-channel promotion', () => {
  for (const v of ['0.0.0', '0.1.0', '1.2.3-preview.0', before]) validateVersion(v)
  for (const v of [
    '01.2.3',
    'v1.2.3',
    '1.0.0-preview.01',
    '1.2.3-rc.1',
    '1.2.3+build',
    '0.1.0\n',
    '1.2.3.4',
    '1.2.3 ;',
    null,
    1,
    '9'.repeat(40) + '.0.0',
  ])
    assert.throws(() => validateVersion(v), /版本/)
  assert.ok(compareVersions('0.10.0', '0.9.1') > 0)
  assert.ok(compareVersions('0.1.0-preview.10', '0.1.0-preview.9') > 0)
  assert.ok(compareVersions(version, before) > 0)
  assert.ok(compareVersions('0.2.0-preview.1', version) > 0)
  assert.throws(() => plan('preview', version), /预览/)
  for (const mode of ['stable', 'resume']) assert.throws(() => plan(mode, before), /正式/)
})

test('only preview can omit its version, selecting the next unused number in the target series', () => {
  const number = (data, previewBase) =>
    planRelease({
      operation: operations.preview,
      version: '',
      ref: 'refs/heads/main',
      data,
      previewBase,
    }).version
  assert.equal(number(meta()), '0.1.0-preview.61')
  assert.equal(number(meta(version, version)), '0.2.0-preview.1')
  const data = meta('0.1.1', '0.1.1', '0.2.0-preview.9')
  data.versions['0.2.0-preview.18'] = { version: '0.2.0-preview.18' }
  data.versions['0.2.0-preview.10'] = { version: '0.2.0-preview.10' }
  assert.equal(number(data), '0.2.0-preview.19')
  assert.equal(number(meta('0.2.0', '0.2.0', '0.2.0-preview.19')), '0.3.0-preview.1')
  assert.equal(number(meta('1.9.7', '1.9.7')), '1.10.0-preview.1')
  assert.equal(number(data, '1.0.0'), '1.0.0-preview.1')
  assert.equal(plan('preview', '0.2.0-preview.22', data).version, '0.2.0-preview.22')
  for (const base of ['0.1.1', '0.1.0', '0.2.0-preview.2', '0.2', 'not a version', ' '])
    assert.throws(() => number(data, base))
  for (const mode of ['dry', 'stable', 'resume', 'sync']) assert.throws(() => plan(mode, ''))
  assert.throws(() => number(meta('0.2.0', '0.2.0', '0.4.0-preview.1')), /预览/)
  assert.throws(() => number(meta('0.1.0', '0.1.0', '0.2.0-preview.9007199254740991')))
  assert.throws(() => number(meta('0.9007199254740991.0', '0.9007199254740991.0')))
  data.versions['0.2.0'] = { version: '0.2.0' }
  assert.throws(() => number(data), /已发布|已存在/)
})

test('an actual release stages a new version on next and preview stays independent', () => {
  const stable = plan('stable')
  assert.equal(stable.tag, 'next')
  assert.equal(stable.promote, 'latest')
  assert.ok(stable.publish && stable.build && stable.formal)
  assert.equal(stable.previousLatest, before)
  assert.equal(stable.previousTarget, before)
  const preview = plan('preview', '0.2.0-preview.1', meta(version, version))
  assert.equal(preview.tag, 'preview')
  assert.equal(preview.previousTarget, before)
  assert.ok(preview.publish && preview.build && !preview.formal)
  assert.equal(preview.promote, '')
  const existing = meta()
  existing.versions[version] = { version }
  assert.throws(() => plan('stable', version, existing), /已存在/)
  assert.throws(() => plan('preview', before), /已存在/)
  assert.throws(() => plan('stable', '0.0.9'), /低于|晚于|更高/)
  assert.throws(() => plan('stable', version, meta(before, '0.3.0')), /next/)
  assert.throws(
    () => plan('preview', '0.2.0-preview.1', meta(version, version, 'unexpected\nvalue')),
    /版本/,
  )
  assert.equal(plan('stable', '0.1.2', meta(version, '0.1.1')).previousTarget, '0.1.1')
  assert.throws(() => plan('stable', version, { ...meta(), name: 'unexpected' }), /包名/)
  assert.throws(() => plan('stable', version, { name: packageName, versions: {} }), /标签/)
})

test('resume only a matching public package, never upload twice or downgrade latest', () => {
  const staged = plan('resume', version, meta(before, version))
  assert.ok(!staged.build && !staged.publish && staged.formal)
  assert.equal(staged.tag, 'next')
  assert.equal(staged.promote, 'latest')
  const done = plan('resume', version, meta(version, '0.2.0'))
  assert.equal(done.tag, 'latest')
  assert.equal(done.promote, '')
  assert.ok(done.formal && !done.build && !done.publish)
  assert.throws(() => plan('resume', version, meta()), /next|不存在/)
  assert.throws(() => plan('resume', version, meta('0.2.0', version)), /回退|低于/)
  const sync = plan('sync', version, meta(version, before))
  assert.equal(sync.tag, 'latest')
  assert.equal(sync.promote, 'next')
  assert.equal(sync.previousTarget, before)
  assert.ok(!sync.formal && !sync.publish && !sync.build)
  assert.throws(() => plan('sync', version, meta()), /latest/)
  assert.throws(() => plan('sync', version, meta(version, '0.1.1')), /next/)
})

test('require successful push checks on the exact original commit, not an earlier run or a pull request', async () => {
  const urls = []
  const run = {
    head_sha: source,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  }
  const gate = async (runs) =>
    checkGates(repository, source, async (path) => {
      urls.push(path)
      return { workflow_runs: runs }
    })
  await gate([run])
  for (const name of ['ci.yml', 'security.yml'])
    assert.ok(
      urls.some(
        (u) =>
          u.includes('/' + name + '/runs?') &&
          u.includes('head_sha=' + source) &&
          u.includes('event=push'),
      ),
    )
  for (const patch of [
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'other' },
    { status: 'in_progress' },
    { conclusion: 'failure' },
    { event: 'pull_request' },
  ])
    await assert.rejects(gate([{ ...run, ...patch }, run]), /检查/)
  await assert.rejects(gate([]), /检查/)
})
