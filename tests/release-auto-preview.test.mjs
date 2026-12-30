import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolveReleasePlan, packageName, operations } from '../scripts/release-plan.mjs'

const head = 'a'.repeat(40),
  old = 'b'.repeat(40),
  newer = 'c'.repeat(40)
const stable = '0.1.0',
  preview = '0.2.0-preview.7'
const repo = 'owner/repo'
const minute = 60_000
function fixture() {
  const env = {
    RELEASE_AUTO_PREVIEW: 'true',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_REPOSITORY: repo,
    GITHUB_SHA: head,
    GITHUB_RUN_ID: '123',
    // A push must never derive the operation, version or deployment target from dispatch inputs.
    RELEASE_OPERATION: operations.stable,
    RELEASE_VERSION: '2.0.0',
  }
  const data = {
    name: packageName,
    'dist-tags': { latest: stable, next: stable, preview },
    versions: {
      [stable]: { version: stable },
      [preview]: { version: preview, huohuo: { previewSource: old } },
    },
  }
  const current = {
    head_sha: head,
    head_branch: 'main',
    event: 'push',
    created_at: new Date(0).toISOString(),
  }
  const state = {
    tip: head,
    time: 0,
    data,
    current,
    calls: [],
    changed: ['product/ui/chat/form.ts'],
    ci: {},
    security: {},
    ancestor: true,
    onWait: () => {},
  }
  const api = async (path) => {
    state.calls.push(path)
    if (path === 'repos/' + repo + '/git/ref/heads/main') return { object: { sha: state.tip } }
    if (path === 'repos/' + repo + '/actions/runs/123') return state.current
    const name = path.match(/workflows\/(ci|security)\.yml\/runs\?/)?.[1]
    assert.ok(name)
    assert.ok(path.includes('event=push') && path.includes('head_sha=' + head))
    return {
      workflow_runs: [{ ...current, status: 'completed', conclusion: 'success', ...state[name] }],
    }
  }
  const git = async (...args) => {
    state.calls.push('git ' + args.join(' '))
    if (args[0] === 'rev-parse') {
      assert.ok(args.includes('refs/tags/huohuo-dsh-v' + stable + '^{commit}'))
      return old + '\n'
    }
    if (args[0] === 'merge-base') {
      if (!state.ancestor) throw Error('diverged')
      return ''
    }
    if (args[0] === 'diff') {
      assert.ok(args.includes('--no-renames') && args.includes(old) && args.includes(head))
      return [...state.changed, ''].join('\0')
    }
    assert.fail('unknown git call')
  }
  const run = () =>
    resolveReleasePlan(env, {
      read: async () => state.data,
      api,
      git,
      now: () => state.time,
      sleep: async (ms) => {
        assert.ok(ms > 0 && ms <= minute)
        state.time += ms
        state.onWait()
      },
    })
  return { state, env, run }
}

test('an opted-in main push waits one quiet window and can only build a preview', async () => {
  const { state, env, run } = fixture()
  const plan = await run()
  assert.equal(state.time, 10 * minute)
  assert.equal(plan.version, '0.2.0-preview.8')
  assert.equal(plan.tag, 'preview')
  assert.equal(plan.mode, 'preview')
  assert.ok(plan.build && plan.publish && !plan.formal && !plan.promote)
  env.RELEASE_PREVIEW_BASE = '1.0.0'
  state.time = 12 * minute
  assert.equal((await run()).version, '1.0.0-preview.1')
  assert.equal(state.time, 12 * minute)
})

test('disabled, unrelated or malformed events cannot reach npm, git or the GitHub API', async () => {
  for (const patch of [
    { RELEASE_AUTO_PREVIEW: '' },
    { RELEASE_AUTO_PREVIEW: 'false' },
    { RELEASE_AUTO_PREVIEW: 'TRUE' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_EVENT_NAME: 'workflow_run' },
    { GITHUB_REF: 'refs/heads/topic' },
    { GITHUB_SHA: 'invalid' },
    { GITHUB_RUN_ID: '12?x' },
  ]) {
    const { env, run, state } = fixture()
    Object.assign(env, patch)
    state.data = null
    await assert.rejects(run())
    assert.deepEqual(state.calls, [])
  }
})

test('coalesce consecutive pushes, recheck late CI and discard a superseded head', async () => {
  const { state, run } = fixture()
  state.time = 8 * minute
  state.security = { status: 'in_progress', conclusion: null }
  state.onWait = () => {
    if (state.time >= 11 * minute) state.security = {}
  }
  assert.equal((await run()).version, '0.2.0-preview.8')
  assert.equal(state.time, 11 * minute)
  for (const when of [0, 5 * minute, 10 * minute]) {
    const f = fixture()
    if (!when) f.state.tip = newer
    f.state.onWait = () => {
      if (f.state.time >= when) f.state.tip = newer
    }
    assert.match((await f.run()).skip, /主线/)
    assert.ok(f.state.time <= when + minute)
  }
})

test('both push checks on the target SHA must pass, and the original workflow must match', async () => {
  for (const workflow of ['ci', 'security'])
    for (const patch of [
      { conclusion: 'failure' },
      { conclusion: 'skipped' },
      { head_sha: newer },
      { event: 'pull_request' },
      { head_branch: 'topic' },
      { status: 'queued', conclusion: null },
    ]) {
      const { run, state } = fixture()
      state[workflow] = patch
      assert.match((await run()).skip, /检查/)
      assert.ok(state.time <= 40 * minute)
    }
  for (const patch of [{ head_sha: newer }, { event: 'pull_request' }, { created_at: 'invalid' }]) {
    const { run, state } = fixture()
    Object.assign(state.current, patch)
    await assert.rejects(run(), /运行/)
  }
})

test('diff against the last published source covers a burst ending with docs, never reissues a package', async () => {
  const { run, state } = fixture()
  state.changed = [
    'README.md',
    'docs/releases/style.md',
    'tests/a.mjs',
    '.github/workflows/ci.yml',
    'scripts/release-notes.mjs',
  ]
  assert.match((await run()).skip, /安装包/)
  assert.equal(state.time, 0)
  for (const path of [
    'sidecar/huohuo/worker.py',
    'distribution/profile-cli.ts',
    'packages/dsh-plugin/package.json',
    'runtime/python.mjs',
    'product/skills/chat/mandates/SKILL.md',
    'scripts/pack-dsh-plugin.mjs',
    'npm-shrinkwrap.json',
  ]) {
    state.changed.push(path)
    assert.equal((await run()).tag, 'preview')
    state.changed.pop()
  }
  state.data.versions[preview].huohuo.previewSource = head
  assert.match((await run()).skip, /已发布/)
  state.data['dist-tags'].preview = '0.1.0-preview.60'
  state.data.versions['0.1.0-preview.60'] = { version: '0.1.0-preview.60' }
  assert.match((await run()).skip, /已发布/)
})

test('after a stable release use its tag, and stop on unknown ancestry or pending next', async () => {
  const { run, state } = fixture()
  delete state.data['dist-tags'].preview
  delete state.data.versions[preview]
  assert.equal((await run()).version, '0.2.0-preview.1')
  assert.ok(state.calls.some((c) => c.includes('refs/tags/huohuo-dsh-v0.1.0')))
  state.ancestor = false
  await assert.rejects(run())
  state.ancestor = true
  state.data['dist-tags'].next = '0.2.0'
  state.data.versions['0.2.0'] = { version: '0.2.0' }
  assert.match((await run()).skip, /next/)
})

test('missing or malformed branch, source and pending release metadata never count as verified', async () => {
  for (const mutation of [
    (state) => {
      state.tip = undefined
    },
    (state) => {
      state.data.versions[preview].huohuo.previewSource = 'NOT-A-SHA'
    },
    (state) => {
      state.data['dist-tags'].next = '0.1.0-preview.55'
    },
  ]) {
    const { run, state } = fixture()
    mutation(state)
    await assert.rejects(run())
  }
})

test('the automatic route is bounded to the preview artifact, upload and public verification', async () => {
  const yaml = await readFile(
    new URL('../.github/workflows/publish-npm.yml', import.meta.url),
    'utf8',
  )
  const jobs = Object.fromEntries(
    [...yaml.matchAll(/^  ([a-z-]+):\n(    name:[\s\S]*?)(?=^  [a-z-]+:|$(?![\s\S]))/gm)].map(
      (m) => [m[1], m[2]],
    ),
  )
  assert.match(yaml, /push:\n    branches: \[main\]/)
  assert.doesNotMatch(yaml, /pull_request_target:|workflow_run:|actions: write/)
  assert.match(yaml, /cancel-in-progress: false\n  queue: max/)
  assert.match(jobs.plan, /vars\.RELEASE_AUTO_PREVIEW == 'true'/)
  assert.match(jobs.plan, /github\.event_name == 'workflow_dispatch' && steps\.facts\.outcome/)
  for (const name of ['build', 'publish', 'verify-package']) {
    assert.match(jobs[name], /RELEASE_VERSION: \$\{\{ needs\.plan\.outputs\.version \}\}/)
    assert.doesNotMatch(jobs[name], /inputs\.version|RELEASE_AI_KEY/)
  }
  assert.match(jobs.build, /"\$PACKAGE_TAG" "\$GITHUB_SHA"/)
  assert.match(jobs.publish, /outputs\.mode == 'preview' && needs\.plan\.outputs\.tag == 'preview'/)
  assert.match(jobs.publish, /\.huohuo\.previewSource == \$sha/)
  assert.match(
    jobs.publish,
    /github\.event_name == 'workflow_dispatch' \|\| steps\.preflight\.outputs\.ready == 'true'/,
  )
  assert.match(jobs['verify-package'], /needs\.publish\.outputs\.uploaded == 'true'/)
  for (const name of ['promote', 'verify', 'github-release', 'readme']) {
    assert.match(jobs[name], /github\.event_name == 'workflow_dispatch'/)
    assert.doesNotMatch(jobs[name], /github\.event_name == 'push'/)
  }
})

test('all manual operations keep their original permissions, including stable gates and dry-run isolation', async () => {
  const { env, run, state } = fixture()
  Object.assign(env, {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    RELEASE_AUTO_PREVIEW: 'false',
    RELEASE_VERSION: '',
  })
  for (const operation of Object.values(operations)) {
    env.RELEASE_OPERATION = operation
    if (operation === operations.preview) assert.equal((await run()).version, '0.2.0-preview.8')
    else await assert.rejects(run())
  }
  env.RELEASE_OPERATION = operations.stable
  env.RELEASE_VERSION = '0.2.0'
  state.security = { conclusion: 'failure' }
  await assert.rejects(run(), /security/)
  state.security = {}
  assert.equal((await run()).promote, 'latest')
  state.data = null
  env.RELEASE_OPERATION = operations.dry
  assert.equal((await run()).publish, false)
})
