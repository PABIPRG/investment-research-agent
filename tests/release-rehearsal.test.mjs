import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main, reviewedChanges } from '../scripts/create-github-release.mjs'
import { rehearsedNotes, rehearsalSummary } from '../scripts/rehearse-release.mjs'
import { runModel } from '../scripts/release-notes.mjs'

const repo = 'owner/repo',
  source = 'a'.repeat(40),
  sha97 = 'b'.repeat(40)
const previous = 'huohuo-dsh-v0.1.0-preview.60'
const titles = { 97: '回测最长支持 7 年', 99: '火火会随着研究进度变换动作' }
const reply = {
  items: [
    { kind: '改进', refs: ['P99'], zh: '火火有了 12 个新动作。', en: 'Huohuo has 12 new moves.' },
  ],
  headline: {
    refs: ['P99', 'P97'],
    zh: '火火有了 12 个新动作，回测最长支持 7 年。',
    en: 'Huohuo has 12 new moves. Run backtests for up to 7 years.',
  },
}
const manual = '- #97 | 改进 | 最长回测 7 年。 | Backtest up to 7 years.'
const native = (number) => [
  number === 99 ? source : sha97,
  'Merge pull request #' + number + ' from owner/topic',
  titles[number],
]
function fixtures(log, existing = false) {
  return async (bin, args) => {
    const path = args.join(' ')
    log.push(bin + ' ' + path)
    if (bin === 'gh') {
      if (path.includes('/releases?'))
        return JSON.stringify([
          [
            { tag_name: previous, draft: false, prerelease: false },
            { tag_name: 'huohuo-dsh-v0.1.0-preview.61', draft: true, prerelease: false },
            ...(existing ? [{ tag_name: 'huohuo-dsh-v0.1.0', draft: true }] : []),
          ],
        ])
      const n = Number(path.match(/\/pulls\/(\d+)/)?.[1])
      assert.ok(args.includes('--jq') && path.includes('body'))
      return JSON.stringify({
        title: titles[n],
        body: '## 用户可以看到什么\n- 火火有 12 个新动作。\n## 验证\n- 测试 95 次。',
        base: repo,
        ref: 'main',
        private: false,
        merged: true,
        sha: n === 99 ? source : sha97,
      })
    }
    if (bin === 'git') {
      if (args[0] === 'merge-base') return ''
      if (args[0] === 'tag') return previous + '\nhuohuo-dsh-v0.1.0-preview.61\n'
      if (args[0] === 'log') return [...native(99), ...native(97), ''].join('\0')
      if (args[0] === 'diff')
        return args[2] && path.includes(source)
          ? 'product/ui/assets/companion/motion.js\0'
          : 'product/ui/strategies/form.ts\0'
      if (args[0] === 'ls-tree') return 'docs/releases/current.md'
      if (args[0] === 'show') return manual
    }
    assert.fail('Unexpected command ' + bin + ' ' + path)
  }
}

async function setup(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-release-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return {
    RELEASE_VERSION: '0.1.0',
    RELEASE_SOURCE: source,
    RELEASE_MODE: 'dry',
    GITHUB_SHA: source,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ID: '123',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: repo,
    REPOSITORY_VISIBILITY: 'public',
    RELEASE_AI_ENABLED: 'true',
    RUNNER_TEMP: root,
    GITHUB_OUTPUT: join(root, 'output'),
    GITHUB_STEP_SUMMARY: join(root, 'summary'),
    ...overrides,
  }
}
const output = async (env) =>
  Object.fromEntries(
    (await readFile(env.GITHUB_OUTPUT, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  )
const config = {
  RELEASE_AI_MODEL: 'glm-5.3-flash',
  RELEASE_AI_KEY: 'test-only',
  RELEASE_AI_ENDPOINT: 'https://model.example/v1/chat/completions',
}
const mock = (data) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }))

test('dry and formal read-only jobs verify the same public facts and use the same accepted bilingual draft', async (t) => {
  for (const mode of ['dry', 'formal']) {
    const log = [],
      run = fixtures(log),
      env = await setup(t, { RELEASE_MODE: mode })
    await main(env, 'facts', run)
    const { status, evidence } = await output(env)
    assert.equal(status, 'ready')
    assert.doesNotMatch(evidence, /测试|火火|owner|topic/)
    assert.match(evidence, /12/)
    assert.doesNotMatch(log.join('\n'), /--method|npm |publish |upload/)
    let request
    await runModel({ ...env, ...config }, async (_, opts) => {
      request = JSON.parse(opts.body)
      return mock(reply)
    })
    assert.equal(request.model, 'glm-5.3-flash')
    assert.match(request.messages[1].content, /12 个新动作/)
    assert.doesNotMatch(request.messages[1].content, /测试|\.js|owner|test-only|Backtest/)
    const result = await output(env)
    const preview = await rehearsedNotes({
      version: env.RELEASE_VERSION,
      repository: repo,
      source,
      run,
      manual,
      evidence,
      serialized: result.draft,
      modelStatus: result.status,
    })
    assert.equal(preview.modelCalled, true)
    assert.equal(preview.modelUsed, true)
    assert.equal(preview.baseSource, 'github')
    assert.equal(preview.facts.previous, previous)
    assert.deepEqual(preview.coverage, { manual: [97], model: [99], fallback: [] })
    assert.equal(preview.highlight.zh, reply.headline.zh)
    const details = {
      ...preview,
      entries: preview.facts.history.length,
      previousTagEstimate: preview.facts.previous,
      readmePreview: true,
    }
    const summary = rehearsalSummary(details, preview)
    assert.ok(summary.includes(reply.headline.zh) && summary.includes(reply.headline.en))
    assert.match(summary, /共合入 2 项改动/)
    assert.match(summary, /#97 保留手写文案/)
    assert.match(summary, /#99 的正文由模型生成/)
    assert.match(summary, /已采用模型摘要/)
    assert.match(summary, /pull\/99/)
    assert.doesNotMatch(summary, /huohuo:headline|test-only|测试 95|owner\/topic/)
    assert.doesNotMatch(rehearsalSummary({ ...details, readmePreview: false }, preview), /首页预览/)
    assert.equal(
      preview.changes,
      reviewedChanges(repo, preview.facts, result.draft, evidence).changes,
    )
    assert.match(preview.changes, /12 个新动作/)
    assert.doesNotMatch(preview.changes, /测试 95/)
    for (const wrong of [
      '',
      JSON.stringify({ ...JSON.parse(evidence), allowed: [] }),
      JSON.stringify({ ...JSON.parse(evidence), source: sha97 }),
    ]) {
      const rendered = reviewedChanges(repo, preview.facts, result.draft, wrong)
      assert.equal(rendered.modelUsed, false)
      assert.doesNotMatch(rendered.changes, /12 个新动作/)
      assert.deepEqual(rendered.coverage.fallback, [99])
    }
  }
})

test('a skipped request differs from an attempted request with no usable answer', async (t) => {
  const run = fixtures([]),
    env = await setup(t)
  await main(env, 'facts', run)
  const { evidence } = await output(env)
  for (const [settings, send, status, called] of [
    [{}, () => assert.fail('missing configuration'), 'not-configured', false],
    [
      config,
      () => {
        throw Error('never show raw service errors')
      },
      'failed',
      true,
    ],
    [config, () => mock({ items: [], headline: null }), 'empty', true],
    [
      config,
      () => mock({ ...reply, headline: { ...reply.headline, refs: ['P1'] } }),
      'failed',
      true,
    ],
  ]) {
    await writeFile(env.GITHUB_OUTPUT, '')
    await runModel({ ...env, ...settings }, send)
    const result = await output(env)
    assert.equal(result.status, status)
    assert.equal(result.draft, undefined)
    const preview = await rehearsedNotes({
      version: env.RELEASE_VERSION,
      repository: repo,
      source,
      run,
      manual,
      evidence,
      modelStatus: result.status,
    })
    assert.equal(preview.modelCalled, called)
    assert.equal(preview.modelUsed, false)
    assert.deepEqual(preview.coverage.fallback, [99])
    assert.match(preview.highlight.zh, /动作/)
    assert.match(preview.highlight.zh, /7 年/)
  }
  assert.doesNotMatch(
    await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
    /raw service|test-only|model\.example/,
  )
  const local = await rehearsedNotes({
    version: env.RELEASE_VERSION,
    repository: repo,
    source,
    run,
    manual,
  })
  assert.equal(local.modelCalled, false)
  assert.equal(local.baseSource, 'local-tags')
  assert.equal(local.facts.previous, 'huohuo-dsh-v0.1.0-preview.61')
})

test('dry-run isolation and recovery guards hold before any model or write step', async (t) => {
  const env = await setup(t)
  for (const patch of [
    { GITHUB_REF: 'refs/heads/dev' },
    { GITHUB_EVENT_NAME: 'push' },
    { RELEASE_SOURCE: sha97 },
  ]) {
    const log = []
    await assert.rejects(main({ ...env, ...patch }, 'facts', fixtures(log)))
    assert.deepEqual(log, [])
  }
  await assert.rejects(main(env, 'publish'), /main/)
  await assert.rejects(main(env, 'check-source'), /main/)
  for (const overrides of [
    { REPOSITORY_VISIBILITY: 'private' },
    { RELEASE_AI_ENABLED: 'false' },
    { RELEASE_MODE: 'formal' },
  ]) {
    const log = []
    await writeFile(env.GITHUB_OUTPUT, '')
    await main({ ...env, ...overrides }, 'facts', fixtures(log, true))
    assert.doesNotMatch(log.join(' '), /pulls\//)
    assert.doesNotMatch(await readFile(env.GITHUB_OUTPUT, 'utf8'), /status=ready/)
  }
  await main({ ...env, RELEASE_VERSION: '0.2.0-preview.1' }, 'facts', fixtures([]))
  assert.equal((await output(env)).status, 'ready')
})

test('an empty comparison or CI-only release never calls a model or promotes workflow text', async (t) => {
  for (const baseExists of [false, true]) {
    const env = await setup(t)
    const calls = []
    const fixture = fixtures(calls)
    const read = (bin, args) => {
      if (bin === 'gh' && !baseExists) return '[[]]'
      if (bin === 'git' && args[0] === 'diff') return '.github/workflows/ci.yml\0'
      if (bin === 'git' && args[0] === 'show') return ''
      return fixture(bin, args)
    }
    await main(env, 'facts', read)
    const { status, evidence } = await output(env)
    assert.equal(status, baseExists ? 'no-eligible-pr' : 'no-base')
    assert.doesNotMatch(calls.join(' '), /pulls\//)
    const result = await rehearsedNotes({
      version: env.RELEASE_VERSION,
      repository: repo,
      source,
      run: read,
      manual: '',
      evidence,
      modelStatus: status,
    })
    assert.equal(result.modelCalled, false)
    assert.equal(result.modelUsed, false)
    assert.equal(result.highlight, null)
    assert.deepEqual(result.coverage, { manual: [], model: [], fallback: [] })
    assert.doesNotMatch(calls.join(' '), /git tag --list/)
  }
})
