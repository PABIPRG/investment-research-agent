import { strict as assert } from 'node:assert'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { matrixOptions, runMatrix } from '../scripts/verify-dsh-matrix.mjs'
import { testedDshVersions } from '../runtime/dsh-compatibility.mjs'

test('matrix selection is independent of admission, deduplicated and limited to DSH package selectors', () => {
  const { versions, jobs, full } = matrixOptions([
    '--versions',
    '9.0.0-next.1,latest,9.0.0-next.1',
    '--full',
    '--jobs',
    '3',
  ])
  assert.deepEqual(versions, ['9.0.0-next.1', 'latest'])
  assert.equal(jobs, 3)
  assert.equal(full, true)
  assert.deepEqual(matrixOptions(['--versions', 'tested']).versions, testedDshVersions)
  assert.ok(matrixOptions([]).versions.length > 0)
  assert.throws(() => matrixOptions(['--python-env', 'env']))
  for (const value of ['', '../user', 'a/b', 'npm:other', 'file:other', '0.3.0,']) {
    assert.throws(() => matrixOptions(['--versions', value]))
  }
  for (const value of ['0', '-1', '1.5', 'NaN'])
    assert.throws(() => matrixOptions(['--jobs', value]))
})

test('bounded workers finish the matrix after a failure, warnings remain nonblocking and diagnostics stay private', async () => {
  let running = 0,
    peak = 0
  const rows = await runMatrix(
    { versions: ['0.1.0', '0.2.0', '0.3.0', '0.4.0'], jobs: 2 },
    async (row) => {
      peak = Math.max(peak, ++running)
      await setImmediate()
      running--
      if (row.requested === '0.1.0') row.warnings.push('版本未验证')
      if (row.requested === '0.2.0') {
        row.stage = '安装 DSH'
        throw Object.assign(Error('private initial URL'), {
          stderr: 'ETARGET private registry output',
        })
      }
      row.stage = '完成'
    },
  )
  assert.equal(peak, 2)
  assert.deepEqual(
    rows.map((row) => row.status),
    ['passed', 'failed', 'passed', 'passed'],
  )
  assert.equal(rows[1].stage, '安装 DSH')
  assert.equal(rows[1].reason, 'ETARGET')
  assert.deepEqual(rows[0].warnings, ['版本未验证'])
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})
