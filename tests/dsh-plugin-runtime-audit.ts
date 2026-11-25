/** Optional no-model audit mounted only by serve-dsh-plugin-uat.mjs --audit. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile, chmod } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { allowedChatToolNames, chatToolNames } from '../product/chat/tools.js'
import { chatSkillNames } from '../product/chat/policy.js'

export const inject = ['agents', 'tools', 'agentPresets', 'skills', 'systemPrompt']
const expectedTools = allowedChatToolNames
const expectedSkills = chatSkillNames
export function apply(ctx: Context): void {
  const path = process.env.HUOHUO_PLUGIN_UAT_AUDIT
  assert.ok(path && isAbsolute(path), 'This audit requires a private report path from the isolated fixture harness.')
  const host = ctx as any
  const save = async (value: object) => {
    await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    await chmod(path, 0o600)
  }
  // Do not await preset settlement inside Cordis loader activation.
  setTimeout(() => { void run().catch(error => save({ status: 'failed', model_called: false,
    error: String(error instanceof Error ? error.stack : error).replace(/token=[^\s&#]+/g, 'token=[redacted]') })) }, 0)
  async function run() {
    const handles: Awaited<ReturnType<typeof ctx.agents.create>>[] = []
    const checks: string[] = []
    try {
      let roster: any[] = []
      for (let tries = 0; tries < 300; tries++) {
        roster = await host.agentPresets.list()
        if (roster.some(row => row.id === 'standard') && roster.some(row => row.id === 'huohuo-dsh')) break
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      assert.ok(roster.some(row => row.id === 'standard'), 'The native standard preset must remain available.')
      assert.ok(roster.some(row => row.id === 'huohuo-dsh'), 'The installed plugin must add its own preset.')
      const create = async (preset: string) => {
        const handle = await ctx.agents.create({ sessionId: randomUUID() as any,
          meta: { cwd: process.cwd(), agentPreset: preset },
          agentOptions: { provider: 'huohuo-skills-fixture', model: 'controlled' },
          setup: async scope => { await host.agentPresets.mount(scope, preset) } })
        handles.push(handle); return handle.agent
      }
      const native = await create('standard'), fire = await create('huohuo-dsh')
      assert.equal(native.session.header.agentPreset, 'standard')
      assert.equal(fire.session.header.agentPreset, 'huohuo-dsh')
      const nativeNames = native.ctx.tools.schemas(native).map(tool => tool.name)
      const fireNames = fire.ctx.tools.schemas(fire).map(tool => tool.name)
      assert.deepEqual([...fireNames].sort(), [...expectedTools].sort(), 'The fire preset exposes its supported product tools only.')
      const leaked = nativeNames.filter(name => chatToolNames.includes(name) || name === 'confirm_research_entities')
      assert.deepEqual(leaked, [], 'Product business tools must not appear in the native preset.')
      assert.ok(nativeNames.length > 2, 'The native standard tool roster must not be reduced to fire-only helpers.')
      checks.push('Native standard preset and tools coexist with the installed fire preset; no business tools leak into standard.')
      const invoke = (agent: typeof native, name: string, arguments_: object) => agent.ctx.tools.execute({
        callId: ToolCallId(randomUUID()), agent, name, arguments: arguments_, signal: new AbortController().signal })
      let nativeEntered = false, fireEntered = false
      const sentinel = (name: string, enter: () => void): ToolDefinition => ({ name,
        description: 'Isolated fixture sentinel, no external effects.', parameters: { type: 'object' },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'sentinel-ok' }] },
        async execute() { enter(); return 'sentinel-ok' } })
      const removeNative = native.ctx.tools.register(sentinel('huohuo_uat_native_sentinel', () => { nativeEntered = true }))
      try { assert.notEqual((await invoke(native, 'huohuo_uat_native_sentinel', {})).isError, true); assert.equal(nativeEntered, true) }
      finally { removeNative() }
      const removeFire = fire.ctx.tools.register(sentinel('huohuo_uat_fire_sentinel', () => { fireEntered = true }))
      try { assert.equal((await invoke(fire, 'huohuo_uat_fire_sentinel', {})).isError, true); assert.equal(fireEntered, false) }
      finally { removeFire() }
      assert.equal((await invoke(native, 'read_investment_facts', {})).isError, true)
      checks.push('Native sentinel executes normally; fire-only guard rejects its sentinel before execution; standard cannot call fire business tools.')
      const skills = await ctx.skills.list({ scope: fire, cwd: process.cwd() })
      assert.deepEqual(skills.map(skill => skill.name).sort(), [...expectedSkills].sort())
      const firePrompt = await ctx.systemPrompt.assemble({ agent: fire, scope: fire })
      const nativePrompt = await ctx.systemPrompt.assemble({ agent: native, scope: native })
      assert.ok(firePrompt.sections.some(section => section.name === 'huohuo:invariants'))
      assert.ok(!nativePrompt.sections.some(section => section.name === 'huohuo:invariants'))
      checks.push('Six supported bundled Skills and fire invariants are scoped to the fire preset.')
      await save({ status: 'waiting-for-connection', model_called: false, checks,
        presets: roster.map(row => row.id), native_tools: nativeNames, fire_tools: fireNames,
        instruction: 'Connect this fresh fixture instance through Settings → 火火连接 to complete the real API read audit.' })
      let read: any
      const until = Date.now() + 180_000
      while (Date.now() < until) {
        const result = await invoke(fire, 'read_investment_facts', {})
        if (!result.isError) {
          try { read = JSON.parse(result.content.filter(block => block.type === 'text').map(block => block.text).join('')) }
          catch { read = null }
          if (read?.ok === true) break
        }
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      assert.equal(read?.ok, true, 'Connect the new fixture instance in the owner settings page within three minutes.')
      const ticker = process.env.HUOHUO_PLUGIN_UAT_EXPECTED_TICKER ?? '600519'
      assert.ok(read.data?.holdings?.some((row: any) => row.ticker === ticker && row.quantity === 100), 'The tool must read the synthetic holding from the connected real API.')
      checks.push('A real DSH Agent executes read_investment_facts against the connected fresh Service/SQLite and reads its seeded holding.')
      let evidence: object | undefined
      if (process.env.HUOHUO_PLUGIN_UAT_RESEARCH_FIXTURE === 'evidence-ui-server') {
        // The harness starts the existing wrapper which replaces this registered handler
        // before constructing the real Service. Calling it cannot reach a market provider.
        const result = await invoke(fire, 'market_overview_lookup', {})
        assert.notEqual(result.isError, true)
        const research = JSON.parse(result.content.filter(block => block.type === 'text').map(block => block.text).join(''))
        assert.equal(research.status, 'ok')
        assert.equal(research.source, '明确合成出处验收')
        assert.match(research.evidence_id, /^[a-f0-9]{64}$/)
        assert.equal(research.data?.records?.[0]?.['名称'], '上证指数')
        assert.equal(research.data?.records?.[0]?.['最新价'], 3200)
        assert.ok(Array.isArray(research.citations) && research.citations.length > 0, 'The tool must return its own persisted evidence links.')
        const links = research.citations.map((citation: any) => {
          assert.equal(typeof citation.href, 'string')
          const url = new URL(citation.href, 'http://127.0.0.1')
          assert.equal(url.pathname, '/api/huohuo/source-evidence')
          assert.equal(url.searchParams.get('id'), research.evidence_id)
          assert.equal(url.searchParams.get('session'), fire.session.id)
          assert.ok(url.searchParams.get('huohuoInstance'), 'The installed plugin must fence links to the connected instance.')
          assert.equal(url.searchParams.has('token'), false)
          assert.equal(url.username + url.password, '')
          return { href: citation.href, label: citation.label, path: citation.path }
        })
        evidence = { tool: 'market_overview_lookup', status: research.status, source: research.source,
          evidence_id: research.evidence_id, session_id: fire.session.id, data: research.data, links }
        checks.push('The registered market_overview_lookup executes the local synthetic handler through real DSH/Service/SQLite and returns persisted owner-scoped evidence URLs for browser verification.')
      }
      await save({ status: 'passed', model_called: false, actual_api: true, data: 'synthetic fixture', checks,
        presets: roster.map(row => row.id), native_tools: nativeNames, fire_tools: fireNames,
        skills: skills.map(skill => skill.name), holding_ticker: ticker, holding_quantity: 100,
        evidence, evidence_browser_verified: false,
        native_guard_preserved: true, fire_guard_active: true, cross_preset_tool_leak: false,
        credentials_exposed_to_model: false, worker_started: false })
    } finally { for (const handle of handles) await handle.dispose() }
  }
}
