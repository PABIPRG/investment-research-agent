import test from 'node:test'
import assert from 'node:assert/strict'
import { waitForNpmRelease, checkDownload, selectedTags } from '../scripts/verify-npm-release.mjs'

const version = '0.1.0-preview.18'
const integrity = 'sha512-example'
const ready = () => ({ status: 200, data: {
  name: '@pab-iprg/huohuo-dsh', versions: { [version]: { name: '@pab-iprg/huohuo-dsh', version, dist: { integrity } } },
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
test('a newly published preview must expose the original commit for the next comparison', async () => {
  const item = ready(), previewSource = 'a'.repeat(40)
  const options = { ...fixture([item]).options, previewSource }
  await assert.rejects(waitForNpmRelease(options), /预览包.*源码/)
  item.data.versions[version].huohuo = { previewSource: 'b'.repeat(40) }
  await assert.rejects(waitForNpmRelease(options), /预览包.*源码/)
  item.data.versions[version].huohuo.previewSource = previewSource
  assert.equal((await waitForNpmRelease(options)).version, version)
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
test('stable checks ignore preview, promotion checks both next and latest, resume can check latest only', async () => {
  assert.deepEqual(selectedTags('preview'),['preview'])
  assert.deepEqual(selectedTags('next'),['next'])
  assert.deepEqual(selectedTags('latest'),['latest'])
  assert.deepEqual(selectedTags('latest,next'),['latest','next'])
  for (const bad of ['','other','latest,preview','latest,next,preview',undefined]) assert.throws(()=>selectedTags(bad))
  const stable = ready()
  stable.data['dist-tags'].latest = '0.1.0'
  stable.data.versions['0.1.0'] = {...stable.data.versions[version], version:'0.1.0'}
  const options = {...fixture([stable]).options, version:'0.1.0', tags:['latest']}
  assert.equal((await waitForNpmRelease(options)).version,'0.1.0')
  stable.data.versions['0.1.0'].name = 'other'
  await assert.rejects(waitForNpmRelease(options),/包名/)
})
test('public download must match the immutable registry tarball and the original build digest', async () => {
  const { createHash } = await import('node:crypto')
  const bytes = Buffer.from('original package')
  const integrity = 'sha512-'+createHash('sha512').update(bytes).digest('base64')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const tarball = 'https://registry.npmjs.org/@pab-iprg/huohuo-dsh/-/huohuo-dsh-0.1.0.tgz'
  const metadata = {dist:{tarball,integrity}}
  assert.equal(await checkDownload(metadata,async () => new Response(bytes)), sha256)
  await assert.rejects(checkDownload(metadata,async () => new Response('changed')),/摘要/)
  await assert.rejects(checkDownload({...metadata,dist:{tarball:'https://example.com/a'}},async()=>assert.fail()),/地址/)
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
