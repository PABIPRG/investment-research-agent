import test from 'node:test'
import assert from 'node:assert/strict'
import { waitForNpmRelease, releaseTags } from '../scripts/verify-npm-release.mjs'

const version = '0.1.0-preview.18'
const integrity = 'sha512-example'
const ready = () => ({ status: 200, data: {
  versions: { [version]: { version, dist: { integrity } } },
  'dist-tags': { preview: version, latest: version, next: version },
} })
function fixture(responses) {
  let time = 0, calls = 0
  const logs = []
  return { logs, options: { version, integrity, tags: ['preview', 'latest', 'next'],
    timeoutMs: 60_000, pollMs: 15_000, now: () => time,
    sleep: async ms => { time += ms }, log: text => logs.push(text),
    fetchMetadata: async () => {
      const result = responses[Math.min(calls++, responses.length - 1)]
      if (result instanceof Error) throw result
      return result
    },
  }, calls: () => calls, time: () => time }
}
test('pending version and tags are retried until the exact published integrity is visible', async () => {
  const pendingTags = ready()
  pendingTags.data['dist-tags'].next = '0.1.0-preview.16'
  const f = fixture([{ status: 404 }, { status: 200, data: { versions: {} } }, pendingTags, ready()])
  await waitForNpmRelease(f.options)
  assert.equal(f.calls(), 4)
  assert.equal(f.time(), 45_000)
  assert.ok(f.logs.some(line => line.includes('404')))
  assert.ok(f.logs.some(line => line.includes('next=0.1.0-preview.16')))
})
test('query failures and rate limiting are reported and retried within the deadline', async () => {
  const f = fixture([new Error('network down'), { status: 429 }, { status: 503 }, ready()])
  await waitForNpmRelease(f.options)
  assert.equal(f.calls(), 4)
  assert.ok(f.logs.some(line => line.includes('网络')))
  assert.ok(f.logs.some(line => line.includes('429')))
})
test('a different immutable integrity fails immediately without retrying or publishing', async () => {
  const f = fixture([ready()])
  await assert.rejects(waitForNpmRelease({ ...f.options, integrity: 'sha512-other' }), /摘要不一致/)
  assert.equal(f.calls(), 1)
})
test('authentication failures are explicit, rather than hidden as publication delays', async () => {
  for (const status of [401, 403]) {
    const f = fixture([{ status }])
    await assert.rejects(waitForNpmRelease(f.options), new RegExp(String(status)))
    assert.equal(f.calls(), 1)
  }
})
test('the deadline retains the final registry state and tells the operator upload is not undone', async () => {
  const f = fixture([{ status: 404 }])
  await assert.rejects(waitForNpmRelease(f.options), /等待超时.*404.*上传.*重新发布/)
  assert.equal(f.time(), 60_000)
  assert.equal(f.calls(), 4)
})
test('tag-only verification still requires a published version with an integrity', async () => {
  const incomplete = ready()
  delete incomplete.data.versions[version].dist.integrity
  const f = fixture([incomplete, ready()])
  await waitForNpmRelease({ ...f.options, integrity: '' })
  assert.equal(f.calls(), 2)
})
test('verify only the selected tags, retaining latest when syncing next alone', () => {
  assert.deepEqual(releaseTags(false, false), ['preview'])
  assert.deepEqual(releaseTags(true, false), ['preview', 'latest'])
  assert.deepEqual(releaseTags(false, true), ['preview', 'latest', 'next'])
  assert.deepEqual(releaseTags(true, true), ['preview', 'latest', 'next'])
})
test('the default verification window accepts availability delayed beyond five minutes', async () => {
  const f = fixture([ready()])
  let time = 0
  await waitForNpmRelease({ ...f.options, timeoutMs: undefined, now: () => time,
    sleep: async ms => { time += ms },
    fetchMetadata: async () => time < 12 * 60_000 ? { status: 404 } : ready(),
  })
  assert.equal(time, 12 * 60_000)
})
