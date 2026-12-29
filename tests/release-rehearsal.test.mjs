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
      if (args[0] === 'ls-tree' && args[1] === '-l') {
        assert.equal(args[2], source)
        return args
          .slice(4)
          .map((file) => '100644 blob ' + source + '   1234\t' + file)
          .join('\n')
      }
      if (args[0] === 'ls-tree') return 'docs/releases/current.md'
      if (args[0] === 'show' && !args[1].endsWith('current.md')) {
        assert.equal(args[1].slice(0, 41), source + ':')
        return readFile(new URL('../' + args[1].slice(41), import.meta.url), 'utf8')
      }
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

const glm = {
  ...config,
  RELEASE_AI_ENDPOINT: 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
}
const httpError = (status, code, retryAfter = '0') =>
  new Response(
    JSON.stringify({ error: { code, message: 'unsafe-model-text\n::error::test-only' } }),
    {
      status,
      headers: { 'Retry-After': retryAfter },
    },
  )

async function modelRun(t, responses, settings = glm) {
  const env = await setup(t, settings)
  const run = fixtures([])
  await main(env, 'facts', run)
  const { evidence } = await output(env)
  await writeFile(env.GITHUB_OUTPUT, '')
  const requests = []
  await runModel(env, (url, opts) => {
    requests.push({ ...opts, url: url.href })
    return responses[requests.length - 1]()
  })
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
    modelAttempts: result.attempts,
  })
  const summary = rehearsalSummary(
    { ...preview, entries: 2, previousTagEstimate: previous },
    preview,
  )
  const reported = [
    await readFile(env.GITHUB_OUTPUT, 'utf8'),
    await readFile(env.GITHUB_STEP_SUMMARY, 'utf8'),
    summary,
  ].join('\n')
  assert.doesNotMatch(
    reported,
    /unsafe-model-text|test-only|::error::|model\.example|open\.bigmodel|secret-marker/,
  )
  return { result, preview, requests, summary, reported }
}

test('the Coding Plan base and full URL use only its dedicated route, including retries', async (t) => {
  const base = 'https://open.bigmodel.cn/api/coding/paas/v4'
  const full = base + '/chat/completions'
  for (const endpoint of [base, base + '/', full]) {
    const { requests, preview, summary } = await modelRun(
      t,
      [() => httpError(503), () => mock(reply)],
      { ...glm, RELEASE_AI_ENDPOINT: endpoint },
    )
    assert.deepEqual(
      requests.map((x) => x.url),
      [full, full],
    )
    assert.deepEqual(
      preview.modelAttempts.map((a) => a.endpoint),
      ['glm-coding-plan', 'glm-coding-plan'],
    )
    assert.match(summary, /智谱 Coding Plan 接口/)
    assert.doesNotMatch(summary, /智谱标准接口/)
  }
  const denied = await modelRun(t, [() => httpError(429, '1315')], {
    ...glm,
    RELEASE_AI_ENDPOINT: full,
  })
  assert.equal(denied.requests.length, 1)
  assert.match(denied.summary, /智谱 1315.*套餐/)
  assert.equal(denied.preview.modelUsed, false)
})

test('explicit standard and custom endpoints stay distinct without exposing endpoint details', async (t) => {
  const { requests, summary } = await modelRun(t, [() => mock(reply)])
  assert.equal(requests[0].url, glm.RELEASE_AI_ENDPOINT)
  assert.match(summary, /智谱标准接口/)
  const other = { ...config, RELEASE_AI_ENDPOINT: 'https://model.example/api/coding/paas/v4' }
  const custom = await modelRun(t, [() => httpError(429, '1113'), () => mock(reply)], other)
  assert.deepEqual(
    custom.requests.map((x) => x.url),
    [other.RELEASE_AI_ENDPOINT, other.RELEASE_AI_ENDPOINT],
  )
  assert.equal(custom.preview.modelUsed, true)
  assert.doesNotMatch(custom.reported, /智谱|1113|账户欠费/)
})

test('a transient GLM error retries once with the same facts and deadline, and keeps both outcomes', async (t) => {
  const { preview, requests, summary } = await modelRun(t, [
    () => httpError(429, '1302'),
    () => mock(reply),
  ])
  assert.equal(requests.length, 2)
  assert.equal(requests[0].signal, requests[1].signal)
  assert.equal(requests[0].body, requests[1].body)
  assert.equal(preview.modelUsed, true)
  assert.deepEqual(
    preview.modelAttempts.map((a) => a.reason),
    ['rate_limit', 'ok'],
  )
  assert.equal(preview.modelAttempts[0].httpStatus, 429)
  assert.equal(preview.modelAttempts[0].providerCode, '1302')
  assert.ok(preview.modelAttempts.every((a) => Number.isInteger(a.elapsedMs) && a.elapsedMs >= 0))
  assert.match(summary, /HTTP 429.*1302/)
  assert.match(summary, /已采用模型摘要/)
  assert.doesNotMatch(summary, /\[!WARNING\]/)
  assert.deepEqual(preview.coverage, { manual: [97], model: [99], fallback: [] })
})

test('authentication, quota and long Retry-After never trigger another paid request', async (t) => {
  for (const [status, code, expected] of [
    [401, 'secret-marker', 'http'],
    [400, '1211', 'model_unknown'],
    [429, 1113, 'billing'],
    [429, '1308', 'quota'],
    [403, 'secret-marker', 'http'],
    [503, 'secret-marker', 'http'],
  ]) {
    const { preview, requests, summary, result } = await modelRun(t, [
      () => httpError(status, code, status === 503 ? '120' : '0'),
    ])
    assert.equal(requests.length, 1)
    assert.equal(result.draft, undefined)
    assert.equal(preview.modelStatus, 'failed')
    assert.deepEqual(
      preview.modelAttempts.map((a) => a.reason),
      [expected],
    )
    assert.match(summary, new RegExp('HTTP ' + status))
    assert.match(summary, /\[!WARNING\]/)
    assert.deepEqual(preview.coverage, { manual: [97], model: [], fallback: [99] })
  }
})

test('a rejected headline is repaired using only the error category and the original public facts', async (t) => {
  const { preview, requests, summary } = await modelRun(t, [
    () => mock({ ...reply, headline: { ...reply.headline, en: 'unsafe-model-text 42' } }),
    () => mock(reply),
  ])
  assert.equal(requests.length, 2)
  assert.doesNotMatch(requests[1].body, /unsafe-model-text|test-only|测试 95/)
  const [first, retry] = requests.map((x) => JSON.parse(x.body).messages)
  assert.deepEqual(first[1], retry[1])
  assert.match(retry[0].content, /上次.*数字/)
  assert.equal(preview.modelAttempts[0].reason, 'number_mismatch')
  assert.equal(preview.modelAttempts[0].field, 'headline')
  assert.match(summary, /首页.*数字/)
  assert.equal(preview.highlight.zh, reply.headline.zh)
})

test('malformed replies and validation failures are distinguished without printing any rejected text', async (t) => {
  const item = reply.items[0]
  for (const [response, reason, field] of [
    [() => new Response('unsafe-model-text'), 'response_json'],
    [() => new Response('{}'), 'missing_content'],
    [
      () =>
        new Response(JSON.stringify({ choices: [{ message: { content: 'unsafe-model-text' } }] })),
      'content_json',
    ],
    [() => mock({ items: [null] }), 'kind', 'items[0]'],
    [() => mock({ items: [{ ...item, refs: ['secret-marker'] }] }), 'refs', 'items[0]'],
    [() => mock({ items: [item, item] }), 'duplicate_ref', 'items[1]'],
    [() => mock({ items: [{ ...item, zh: '火火'.repeat(70) }] }), 'length', 'items[0]'],
    [
      () => mock({ items: [{ ...item, zh: '增加 37 个动作。', en: '37 moves.' }] }),
      'number_source',
      'items[0]',
    ],
    [
      () => {
        throw new Error('unsafe-model-text')
      },
      'network',
    ],
  ]) {
    const { preview, requests, summary } = await modelRun(t, [response, response])
    assert.equal(requests.length, 2, reason)
    assert.deepEqual(
      preview.modelAttempts.map((a) => a.reason),
      [reason, reason],
    )
    assert.equal(preview.modelAttempts[0].field, field)
    assert.equal(preview.modelUsed, false)
    assert.match(summary, /\[!WARNING\]/)
    assert.match(summary, /第 2 次/)
    assert.match(summary, /#99 已按合入记录补齐/)
  }
})

test('an expired deadline stops immediately, without forwarding error text to the runner', async (t) => {
  const controller = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => controller.signal)
  const { preview, requests, summary } = await modelRun(t, [
    () => {
      controller.abort(new DOMException('unsafe-model-text', 'TimeoutError'))
      controller.signal.throwIfAborted()
    },
  ])
  assert.equal(requests.length, 1)
  assert.equal(preview.modelAttempts[0].reason, 'timeout')
  assert.match(summary, /超时/)
})

test('Actions warns once on final failure, never on recovered or intentionally skipped requests', async (t) => {
  const warnings = t.mock.method(console, 'warn', () => {})
  const settings = { ...glm, GITHUB_ACTIONS: 'true' }
  await modelRun(t, [() => httpError(503), () => mock(reply)], settings)
  assert.equal(warnings.mock.callCount(), 0)
  await modelRun(t, [() => httpError(503), () => httpError(429, 1113)], settings)
  assert.equal(warnings.mock.callCount(), 1)
  const [message] = warnings.mock.calls[0].arguments
  assert.match(message, /^::warning title=.*第 2 次.*HTTP 429.*1113.*欠费/)
  assert.doesNotMatch(message, /unsafe-model-text|test-only|::error::|open\.bigmodel|\n/)
  for (const modelStatus of ['disabled', 'offline', 'not-public', 'no-base', 'no-eligible-pr']) {
    const result = await rehearsedNotes({
      version: '0.1.0',
      repository: repo,
      source,
      run: fixtures([]),
      manual,
      modelStatus,
    })
    assert.deepEqual(result.modelAttempts, [])
    assert.doesNotMatch(rehearsalSummary(result, result), /\[!WARNING\]/)
  }
})

test('content filtering, oversize replies and a valid empty draft stop without redrafting', async (t) => {
  for (const [response, reason] of [
    [
      () => new Response(JSON.stringify({ choices: [{ finish_reason: 'content_filter' }] })),
      'filtered',
    ],
    [() => new Response('x'.repeat(64001)), 'response_size'],
    [() => mock({ items: [], headline: null }), 'empty'],
  ]) {
    const { preview, requests, summary } = await modelRun(t, [response])
    assert.equal(requests.length, 1)
    assert.equal(preview.modelAttempts[0].reason, reason)
    assert.equal(preview.modelUsed, false)
    assert.match(summary, /\[!WARNING\]/)
  }
})

test('untrusted diagnostics never reach rehearsal output, and a discarded draft is conspicuous', async () => {
  for (const modelAttempts of [
    'unsafe-model-text',
    JSON.stringify([{ reason: 'unsafe-model-text', elapsedMs: 10 }]),
    JSON.stringify([{ reason: 'http', httpStatus: 'unsafe-model-text', elapsedMs: 10 }]),
    JSON.stringify([{ reason: 'ok', providerCode: 'unsafe-model-text', elapsedMs: 10 }]),
    JSON.stringify([{ reason: 'text', field: 'unsafe-model-text', elapsedMs: 10 }]),
    JSON.stringify([{ reason: 'ok', endpoint: 'unsafe-model-text', elapsedMs: 10 }]),
    JSON.stringify([{ reason: 'ok', raw: 'unsafe-model-text', elapsedMs: 10 }]),
  ]) {
    const preview = await rehearsedNotes({
      version: '0.1.0',
      repository: repo,
      source,
      run: fixtures([]),
      manual,
      modelAttempts,
      modelStatus: 'generated',
      evidence: JSON.stringify({ source, previous, allowed: [] }),
      serialized: JSON.stringify({ ...reply, source: sha97, previous }),
    })
    assert.equal(preview.modelUsed, false)
    assert.doesNotMatch(JSON.stringify(preview), /unsafe-model-text/)
    assert.match(preview.modelReviewIssue, /源码提交或上一版/)
    assert.match(rehearsalSummary(preview, preview), /\[!WARNING\]/)
  }
})

test('the final review distinguishes missing step output from invalid evidence or copy', async (t) => {
  const env = await setup(t)
  const run = fixtures([])
  await main(env, 'facts', run)
  const { evidence } = await output(env)
  const draft = JSON.stringify({ ...reply, source, previous })
  for (const [serialized, proof, why] of [
    ['', evidence, /未收到.*文案/],
    [draft, 'unsafe-model-text', /来源记录/],
    [draft.replace('12 new moves', '13 new moves'), evidence, /正文第 1 条.*数字不一致/],
  ]) {
    const preview = await rehearsedNotes({
      version: '0.1.0',
      repository: repo,
      source,
      run,
      manual,
      evidence: proof,
      serialized,
      modelStatus: 'generated',
    })
    assert.equal(preview.modelUsed, false)
    assert.match(preview.modelReviewIssue, why)
    assert.match(rehearsalSummary(preview, preview), why)
    assert.doesNotMatch(JSON.stringify(preview), /unsafe-model-text|13 new moves/)
  }
})

test('a partial guide stops the model step before looking up PRs and preserves the release fallback', async (t) => {
  for (const mode of ['dry', 'formal']) {
    const log = [],
      read = fixtures(log)
    const env = await setup(t, { RELEASE_MODE: mode })
    const run = (bin, args) =>
      bin === 'git' && args[0] === 'ls-tree' && args[1] === '-l'
        ? '100644 blob ' + source + '   1234\tdocs/releases/style.md'
        : read(bin, args)
    await main(env, 'facts', run)
    const { status, evidence } = await output(env)
    assert.equal(status, 'invalid-guide')
    assert.deepEqual(JSON.parse(evidence).allowed, [])
    assert.doesNotMatch(log.join('\n'), /pulls\//)
    await assert.rejects(readFile(join(env.RUNNER_TEMP, 'release-facts.json')), { code: 'ENOENT' })
    const preview = await rehearsedNotes({
      version: env.RELEASE_VERSION,
      repository: repo,
      source,
      run,
      manual,
      evidence,
      modelStatus: status,
    })
    assert.equal(preview.modelCalled, false)
    assert.deepEqual(preview.coverage, { manual: [97], model: [], fallback: [99] })
    assert.match(
      rehearsalSummary({ ...preview, entries: 2, previousTagEstimate: previous }, preview),
      /WARNING.*术语表/s,
    )
  }
})

test('dry and formal read-only jobs verify the same public facts and use the same accepted bilingual draft', async (t) => {
  for (const mode of ['dry', 'formal']) {
    const log = [],
      run = fixtures(log),
      env = await setup(t, {
        RELEASE_MODE: mode,
        GITHUB_SHA: mode === 'formal' ? 'c'.repeat(40) : source,
      })
    await main(env, 'facts', run)
    const { status, evidence } = await output(env)
    assert.equal(status, 'ready')
    assert.doesNotMatch(evidence, /测试|火火|owner|topic|glossary|examples/)
    assert.match(evidence, /12/)
    assert.doesNotMatch(log.join('\n'), /--method|npm |publish |upload/)
    let request
    await runModel({ ...env, ...config }, async (_, opts) => {
      request = JSON.parse(opts.body)
      return mock(reply)
    })
    assert.equal(request.model, 'glm-5.3-flash')
    assert.match(request.messages[1].content, /12 个新动作/)
    const { guide, changes } = JSON.parse(request.messages[1].content)
    assert.ok(guide.product.length && guide.examples.length && guide.glossary.length)
    assert.doesNotMatch(JSON.stringify(changes), /测试|\.js|owner|test-only|Backtest/)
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
    assert.deepEqual(preview.facts.guide, guide)
    assert.doesNotMatch(
      await readFile(env.GITHUB_OUTPUT, 'utf8'),
      /glossary|examples|forward-adjusted/,
    )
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
