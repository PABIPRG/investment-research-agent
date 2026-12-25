import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { renderSkillContent } from '@deepseek-ai/dsh-skill'
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { apply } from '../product/chat/guard.js'
import { chatSkillNames } from '../product/chat/policy.js'

test('聊天允许产品原生 Skill，拒绝外部 Skill 和执行工具', () => {
  let guard: (call: any) => unknown = () => 'not installed'
  apply({ tools: { guard: (fn: typeof guard) => { guard = fn } }, on() {} } as any)
  for (const name of chatSkillNames) {
    assert.equal(guard({ name: 'skill', arguments: { name } }), undefined)
  }
  for (const name of ['user-secret-skill', '../outside', 'huohuo-bounded-quote']) {
    assert.ok(guard({ name: 'skill', arguments: { name } }))
  }
  assert.ok(guard({ name: 'skill', arguments: { name: 'huohuo-research-chat', path: '/tmp' } }))
  for (const name of ['bash', 'pwsh', 'web_fetch', 'subagent', 'run_code']) assert.ok(guard({ name, arguments: {} }))
  for (const name of ['read', 'read_image', 'write', 'edit', 'present']) assert.equal(guard({ name, arguments: {} }), undefined)
})

test('按 DSH 实际加载的聊天方法可独立使用，策略完整示例位于压缩保留区', async (t) => {
  const signal = new AbortController().signal
  const provider = new FileSystemSkillProvider(
    new Context(),
    { signal, invalidate() {} },
    {
      providerName: 'huohuo-bundled',
      bundledSkillDir: resolve('product/skills/chat'),
      includeDefaultRoots: false,
      watch: false,
    },
  )
  t.after(() => provider.dispose())
  const observation = await provider.list({ signal })
  const candidates = Array.isArray(observation) ? observation : observation.candidates
  assert.deepEqual(candidates.map((s) => s.name).sort(), [...chatSkillNames].sort())
  for (const candidate of candidates) {
    const skill = await provider.get(candidate, { signal })
    assert.ok(skill?.content, candidate.name)
    assert.doesNotMatch(skill.content, /\]\((?:\.\.?\/|[^):]+\.md\b)/i, candidate.name)
    if (candidate.name !== 'huohuo-strategies') continue
    const content = renderSkillContent(skill)
    // DSH tool-result-pruner values in packages/dsh-plugin/cordis.patch.yml.
    assert.ok([...content].length <= 8192, '策略正文不应触发剪枝')
    const example = [...content]
      .slice(0, 4096)
      .join('')
      .match(/```json\n([\s\S]+?)\n```/)
    assert.ok(example, '保留区缺少完整请求')
    const { action, payload } = JSON.parse(example[1])
    assert.equal(action, 'create')
    assert.equal(payload.kind, 'composable')
    assert.deepEqual(Object.keys(payload.rule).sort(), [
      'execution',
      'exits',
      'parameters',
      'signal',
      'timeframe',
      'version',
    ])
    for (const word of [
      '自然日',
      '交易日',
      'search_securities',
      'list_strategy_plugins',
      '安装目录',
      'request_key',
    ])
      assert.ok(content.includes(word), word)
  }
})
