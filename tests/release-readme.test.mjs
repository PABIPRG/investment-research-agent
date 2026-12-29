import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  updateReadmes,
  publishReadmes,
  readmePaths,
  start,
  end,
} from '../scripts/release-readme.mjs'
import { readmeTitle } from '../scripts/release-notes.mjs'

const repository = 'owner/repo',
  version = '0.1.0',
  root = 'https://github.com/' + repository
const files = Object.fromEntries(
  ['README.md', 'README.en.md'].map((name) => [
    name,
    name +
      '\n' +
      start +
      '\n' +
      [60, 58, 52, 45]
        .map(
          (n) =>
            `- [**2026-12-20**](${root}/releases/tag/huohuo-dsh-v0.1.0-preview.${n}) · item ${n}`,
        )
        .join('\n') +
      '\n' +
      end +
      '\nkeep\n',
  ]),
)
const news = {
  version,
  repository,
  publishedAt: '2026-12-29T16:01:00Z',
  highlight: { zh: '回测最长支持 7 年。', en: 'Backtest up to 7 years of data.' },
}

test('the two actual entry points have matching dates and release links, including in the source export', async () => {
  const files = {}
  for (const name of readmePaths)
    files[name] = await readFile(new URL('../' + name, import.meta.url), 'utf8')
  const repo = 'PABIPRG/investment-research-agent'
  const next = updateReadmes(files, { ...news, repository: repo, version: '900000.0.0' })
  for (const name of readmePaths) {
    assert.equal(next[name].split(start)[0], files[name].split(start)[0])
    assert.equal(next[name].split(end)[1], files[name].split(end)[1])
    assert.equal(next[name].split(start)[1].split(end)[0].trim().split('\n').length, 4)
    assert.match(next[name], /单插件代码交付与生态发布准备.md#手动发布火火/)
  }
})

test('roll only the two marked sections, in Beijing time, once per version', () => {
  const changed = updateReadmes(files, news)
  assert.deepEqual(Object.keys(changed), readmePaths)
  for (const name of readmePaths) {
    assert.ok(changed[name].startsWith(name + '\n' + start))
    assert.ok(changed[name].endsWith(end + '\nkeep\n'))
    assert.match(changed[name], /2026-12-30/)
    assert.doesNotMatch(changed[name], /preview\.45/)
    assert.equal(changed[name].split('/releases/tag/').length, 5)
  }
  assert.match(changed['README.md'], /回测最长支持 7 年/)
  assert.match(changed['README.en.md'], /Backtest up to 7 years/)
  assert.deepEqual(updateReadmes(changed, news), changed)
  assert.throws(() => updateReadmes({ ...files, 'README.en.md': 'missing markers' }, news), /标记/)
  assert.throws(
    () =>
      updateReadmes(
        { ...files, 'README.en.md': files['README.en.md'].replace('preview.58', 'preview.57') },
        news,
      ),
    /一致/,
  )
  assert.throws(() => updateReadmes(changed, { ...news, version: '0.0.9' }), /较新/)
})

function fixture() {
  let head = null,
    pr = null,
    tick = 1,
    failPr = false
  const records = { base: files },
    writes = []
  const state = {
    latest: version,
    files: records,
    writes,
    get head() {
      return head
    },
    get pr() {
      return pr
    },
    failPrOnce() {
      failPr = true
    },
    async api(path, method = 'GET', body) {
      assert.ok(path.startsWith('repos/' + repository + '/'))
      const endpoint = path.slice(('repos/' + repository + '/').length)
      if (method !== 'GET') writes.push([endpoint, method, body])
      if (endpoint.startsWith('pulls?')) return pr ? [pr] : []
      if (endpoint.startsWith('git/ref/heads/')) return head ? { object: { sha: head } } : null
      if (endpoint.startsWith('commits/')) {
        const key = endpoint.slice(8)
        return {
          sha: key === 'main' ? 'base' : head,
          author: { login: state.actor ?? 'github-actions[bot]' },
          commit: { message: readmeTitle, tree: { sha: 'tree' } },
        }
      }
      if (endpoint.startsWith('contents/')) {
        const [name, key] = endpoint.slice(9).split('?ref=')
        return { encoding: 'base64', content: Buffer.from(records[key][name]).toString('base64') }
      }
      if (endpoint === 'git/trees') {
        assert.deepEqual(
          body.tree.map((f) => f.path),
          readmePaths,
        )
        records['c' + tick] = Object.fromEntries(body.tree.map((f) => [f.path, f.content]))
        return { sha: 'newtree' }
      }
      if (endpoint === 'git/commits') {
        assert.deepEqual(body.parents, [head ?? 'base'])
        return { sha: 'c' + tick++ }
      }
      if (endpoint === 'git/refs' || endpoint.startsWith('git/refs/heads/')) {
        assert.match(body.ref ?? endpoint, /heads\/codex\/huohuo-readme-/)
        assert.notEqual(body.force, true)
        head = body.sha
        if (pr) pr.head.sha = head
        return { object: { sha: head } }
      }
      if (endpoint === 'pulls' && method === 'POST') {
        if (failPr) {
          failPr = false
          throw Error('PR permission denied')
        }
        assert.equal(body.base, 'main')
        assert.match(body.title, /^\[AI\] /)
        pr = {
          html_url: root + '/pull/12',
          head: { ref: body.head, sha: head, repo: { full_name: repository } },
          title: body.title,
          base: { ref: 'main' },
          user: { login: 'github-actions[bot]' },
        }
        return pr
      }
      assert.fail('unexpected endpoint: ' + endpoint)
    },
  }
  state.send = () =>
    publishReadmes({ ...news, version: state.latest }, state.api, async () => state.latest)
  return state
}

test('README PR is created once, reused on a second release and never pushed to main', async () => {
  const f = fixture()
  assert.equal(await f.send(), root + '/pull/12')
  const count = f.writes.length
  await f.send()
  assert.equal(f.writes.length, count)
  f.latest = '0.1.1'
  assert.equal(await f.send(), root + '/pull/12')
  assert.match(f.files[f.head]['README.md'], /v0\.1\.1/)
  assert.match(f.files[f.head]['README.md'], /v0\.1\.0\)/)
  assert.equal(f.writes.filter(([e]) => e === 'pulls').length, 1)
})
test('losing the PR after creating its branch can resume, but a human edit or stale latest stops it', async () => {
  const f = fixture()
  f.failPrOnce()
  await assert.rejects(f.send(), /permission/)
  await f.send()
  assert.equal(f.writes.filter(([e]) => e === 'git/commits').length, 1)
  const count = f.writes.length
  f.actor = 'maintainer'
  await assert.rejects(f.send(), /人工/)
  assert.equal(f.writes.length, count)
  await assert.rejects(
    publishReadmes(news, fixture().api, async () => '0.2.0'),
    /latest/,
  )
})
