import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseHistory,
  choosePrevious,
  prepareFacts,
  draftNotes,
  renderChanges,
  validateDraft,
  fromHighlight,
  publicFacts,
  collectFacts,
} from '../scripts/release-notes.mjs'
import { reviewedChanges } from '../scripts/create-github-release.mjs'

const repo = 'owner/repo',
  source = 'a'.repeat(40),
  previous = 'huohuo-dsh-v0.1.0-preview.60'
const change = { id: 'P97', sha: source, title: '回测支持 7 年行情', pr: 97, product: true }
const history = [
  change,
  { id: 'P95', sha: 'b'.repeat(40), title: '并行执行持续集成', pr: 95, product: false },
]
const facts = prepareFacts({ source, previous, history, manual: '' })
const entry = {
  kind: '新增',
  refs: ['P97'],
  zh: '回测最长支持 7 年。',
  en: 'Backtest up to 7 years of data.',
}
const answer = { items: [entry], spotlight: 0 }
const config = {
  enabled: 'true',
  visibility: 'public',
  endpoint: 'https://model.example/v1/chat/completions',
  model: 'example',
  key: 'test-value',
}
const respond = (data) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }] }))

test('the first formal version compares against its published preview ancestor, never a draft, foreign tag or future release', async () => {
  const tag = (tag_name) => ({ tag_name, draft: false, prerelease: false })
  const list = [
    tag(previous),
    tag('other-v0.2.0'),
    tag('huohuo-dsh-v1.0.0'),
    tag('huohuo-dsh-v0.1.0'),
    { ...tag('huohuo-dsh-v0.1.1'), draft: true },
  ]
  assert.equal(await choosePrevious(list, '0.1.0', async () => true), previous)
  assert.equal(await choosePrevious(list, '0.1.1', async () => true), 'huohuo-dsh-v0.1.0')
  assert.equal(await choosePrevious(list, '0.1.1', async (t) => t === previous), previous)
  assert.equal(await choosePrevious(list, '0.1.0', async () => false), null)
  assert.equal(
    await choosePrevious([{ ...tag(previous), prerelease: true }], '0.1.0', async () => true),
    null,
  )
})

test('extract only PR title, handle squash, direct and generated README commits without leaking branches or descriptions', () => {
  const raw =
    [
      source,
      'Merge pull request #97 from someone/private-branch',
      '[AI] 回测支持 7 年行情\n\nbody stays private',
      'b'.repeat(40),
      '[Human] 盘中提醒修复 (#98)',
      'body',
      'c'.repeat(40),
      '[AI] 更新火火最近发布记录 (#99)',
      '',
      'd'.repeat(40),
      '维护脚本',
      '',
      'e'.repeat(40),
      'Merge pull request #100 from someone/codex/huohuo-readme-0.1.0',
      '[AI] 更新火火最近发布记录',
      '',
    ].join('\0') + '\0'
  const items = parseHistory(raw)
  assert.deepEqual(
    items.map((x) => x.pr),
    [97, 98, null],
  )
  assert.equal(items[0].title, change.title)
  assert.equal(items[1].title, '盘中提醒修复')
  assert.doesNotMatch(JSON.stringify(items), /private|body|\[AI\]/)
})

test('ignore old highlights, apply optional bilingual copy only when its PR is part of this release', () => {
  const manual =
    '- 旧迁移说明。\n- #77 | 新增 | 旧功能。 | Old feature.\n- #97 | 新增 | 回测最长支持 7 年。 | Backtest up to 7 years of data.'
  const data = prepareFacts({ source, previous, history, manual })
  const { changes, highlight } = renderChanges(repo, data, null)
  assert.match(changes, /新增/)
  assert.match(changes, /回测最长支持 7 年/)
  assert.match(changes, /pull\/95/)
  assert.match(changes, /preview\.60\.\.\.a{40}/)
  assert.doesNotMatch(changes, /旧迁移|旧功能|Old feature/)
  assert.deepEqual(highlight, { zh: entry.zh, en: entry.en })
  assert.deepEqual(fromHighlight(changes), highlight)
  assert.equal(
    renderChanges(repo, prepareFacts({ source, history: [], previous: null, manual }), null)
      .highlight,
    null,
  )
})

test('resuming later reads the history and optional copy at the original build, never the current tip', async () => {
  const calls = []
  const run = async (bin, args) => {
    assert.equal(bin, 'git')
    calls.push(args)
    switch (args[0]) {
      case 'merge-base':
        return ''
      case 'log':
        return [
          source,
          'Merge pull request #97 from owner/topic',
          '[AI] 回测支持 7 年行情',
          '',
        ].join('\0')
      case 'diff':
        return 'product/strategies.ts\0'
      case 'ls-tree':
        return 'docs/releases/current.md\n'
      case 'show':
        return '- #97 | 改进 | 本版最多回测 7 年。 | Backtest up to 7 years.'
      default:
        assert.fail('Unexpected Git command')
    }
  }
  const releases = [{ tag_name: previous, draft: false, prerelease: false }]
  const input = await collectFacts({ version: '0.1.0', source, releases, run })
  assert.equal(input.history[0].product, true)
  assert.equal(input.curated[0].refs[0], 'P97')
  assert.equal(
    calls.find((args) => args[0] === 'log').at(-1),
    'refs/tags/' + previous + '..' + source,
  )
  assert.equal(
    calls.find((args) => args[0] === 'show').at(-1),
    source + ':docs/releases/current.md',
  )
  assert.deepEqual(
    (await publicFacts(input, repo, () => assert.fail('no manual copy to model'))).history,
    [],
  )
  const empty = await collectFacts({
    version: '0.1.0',
    source,
    releases: [],
    run: () => assert.fail('no base, no log'),
  })
  assert.deepEqual(empty.history, [])
})

test('only filtered public titles leave the process, the response has to cite them', async () => {
  const mixed = prepareFacts({
    source,
    previous,
    manual: '',
    history: [
      ...history,
      { ...change, id: 'P98', pr: 98, title: '联系 staff@example.org' },
      { ...change, id: 'P99', pr: 99, title: '检查 https://internal.invalid' },
      { ...change, id: 'P100', pr: 100, title: '修改密钥和 token 配置' },
      { ...change, id: 'P101', pr: 101, title: 'see ./private/local.md' },
    ],
  })
  let calls = 0
  const draft = await draftNotes(mixed, config, async (url, opts) => {
    calls++
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.headers.Authorization, 'Bearer ' + config.key)
    const body = JSON.parse(opts.body)
    assert.deepEqual(JSON.parse(body.messages[1].content), [{ id: 'P97', title: change.title }])
    assert.doesNotMatch(
      opts.body,
      /private|example.org|internal.invalid|test-value|并行执行持续集成|owner\/repo/,
    )
    return respond(answer)
  })
  assert.equal(calls, 1)
  assert.deepEqual(draft, answer)
  assert.match(renderChanges(repo, mixed, draft).changes, /回测最长支持 7 年/)
})

test('GLM-5.3 Flash and GLM-5.3 use low reasoning effort without changing other models', async () => {
  for (const [model, effort] of [
    ['glm-5.3-flash', 'low'],
    ['glm-5.3', 'low'],
    ['glm-4.7-flash', undefined],
    ['glm-5.3-flashx', undefined],
    ['deepseek-flash', undefined],
  ]) {
    let body
    const draft = await draftNotes(facts, { ...config, model }, async (_, options) => {
      body = JSON.parse(options.body)
      return respond(answer)
    })
    assert.deepEqual(draft, answer)
    assert.equal(body.model, model)
    assert.deepEqual(body.response_format, { type: 'json_object' })
    assert.equal(body.reasoning_effort, effort, model)
    assert.notEqual(body.thinking?.type, 'disabled')
  }
})

test('the summary request has a 90-second deadline and falls back on timeout', async (t) => {
  const controller = new AbortController()
  const timer = t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  let signal
  const draft = await draftNotes(
    facts,
    { ...config, model: 'glm-5.3-flash' },
    async (_, options) => {
      signal = options.signal
      controller.abort(new DOMException('Timed out', 'TimeoutError'))
      signal.throwIfAborted()
      return respond(answer)
    },
  )
  assert.deepEqual(timer.mock.calls[0].arguments, [90_000])
  assert.equal(signal, controller.signal)
  assert.equal(draft, null)
  assert.match(renderChanges(repo, facts, draft).changes, /回测支持 7 年行情/)
})

test('disabled, private, insecure or missing configuration never sends facts', async () => {
  let attempted = 0
  for (const override of [
    { enabled: '' },
    { visibility: 'private' },
    { visibility: '' },
    { key: '' },
    { model: '' },
    { endpoint: 'http://insecure.example' },
    { endpoint: 'https://user:pass@example.org/api' },
  ])
    assert.equal(
      await draftNotes(facts, { ...config, ...override }, async () => {
        attempted++
      }),
      null,
    )
  assert.equal(attempted, 0)
})

test('an outbound summary must match the original merged public PR on main', async () => {
  const result = {
    title: '[AI] ' + change.title,
    merged: true,
    base: repo,
    ref: 'main',
    private: false,
    sha: source,
    body: 'never share',
  }
  const checked = await publicFacts(facts, repo, async (n) => {
    assert.equal(n, 97)
    return result
  })
  assert.equal(checked.history.length, 1)
  assert.doesNotMatch(JSON.stringify(checked), /never share|并行执行持续集成/)
  for (const diff of [
    { title: '标题已改' },
    { private: true },
    { private: null },
    { ref: 'dev' },
    { merged: false },
    { base: 'another/repo' },
    { sha: 'b'.repeat(40) },
  ]) {
    const dropped = await publicFacts(facts, repo, async () => ({ ...result, ...diff }))
    assert.deepEqual(dropped.history, [])
  }
  assert.deepEqual(
    (
      await publicFacts(facts, repo, async () => {
        throw Error('unavailable')
      })
    ).history,
    [],
  )
})

test('the release verifies the summary range again and provides a useful fallback without a model', () => {
  const text = (override) =>
    reviewedChanges(repo, facts, JSON.stringify({ source, previous, ...answer, ...override }))
  assert.match(text({}), /回测最长支持/)
  for (const override of [
    { previous: null },
    { source: 'd'.repeat(40) },
    { items: [{ ...entry, refs: ['P95'] }] },
  ]) {
    const output = text(override)
    assert.doesNotMatch(output, /回测最长支持/)
    assert.match(output.split('<details>')[0], /回测支持 7 年行情/)
  }
})

test('bad or unavailable model falls back without leaking output or mixing in unknown claims', async () => {
  for (const patch of [
    { refs: ['P999'] },
    { refs: ['P95'] },
    { refs: [] },
    { kind: '公告' },
    { zh: '已通过真机验收。' },
    { zh: '请改用 https://example.org' },
    { zh: '<script>' },
    { zh: '回测最长 10 年。' },
    { en: 'Backtest 8 years.' },
    { en: 'Use @name' },
    { zh: '多行\n冒充说明' },
  ])
    assert.throws(() => validateDraft(facts, { ...answer, items: [{ ...entry, ...patch }] }))
  assert.throws(() => validateDraft(facts, { ...answer, spotlight: 9 }))
  assert.throws(() => validateDraft(facts, { ...answer, items: [entry, entry] }))
  for (const bad of [
    async () => respond({}),
    async () => {
      throw Error('failure')
    },
    async () => new Response('html', { status: 503 }),
  ]) {
    assert.equal(await draftNotes(facts, config, bad), null)
    const { changes } = renderChanges(repo, facts, null)
    assert.match(changes, /回测支持 7 年行情/)
    assert.doesNotMatch(changes, /冒充说明|脚本日志|test-value/)
  }
})
