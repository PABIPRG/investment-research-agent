/** Isolated replay only. The request is built from the actual DSH skill result,
 * the live securities lookup and the latest strategy view, never a repo file. */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter,
  ToolCallId,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-user-approval'

export const inject = ['llm', 'tools']
const skill = 'huohuo-strategies'
const clarify = '帮我测一个贵州茅台最近40天'

function nextStep(options: GenerateOptions) {
  const start = options.messages.findLastIndex(
    (m) => m.role === 'user' && m.source?.kind === 'user',
  )
  assert.ok(start >= 0)
  const turn = options.messages.slice(start)
  const input = turn[0].content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim()
  const results = turn.filter((m) => m.role === 'tool')
  const step = results.length
  const raw = (i: number) =>
    results[i].content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
  const value = (i: number) => JSON.parse(raw(i))
  const call = (name: string, args: unknown) => ({ name, args, text: '' })
  const reply = (text: string) => ({ name: '', args: {}, text })
  const dates = input.match(/\d{4}-\d{2}-\d{2}/g)
  if (input !== clarify && (!dates || dates.length !== 2 || !input.includes('布林带')))
    return reply('仅支持本地策略验收输入。')
  if (!step) {
    assert.ok(JSON.stringify(options.messages).includes(skill))
    const manage = options.tools?.find((t) => t.name === 'manage_strategy')
    const schema = (manage?.parameters.properties as any)?.payload.properties.rule
    assert.ok(schema?.required.includes('execution'), '模型未收到策略契约')
    return call('skill', { name: skill })
  }
  const method = raw(0)
  assert.match(method, /<skill_content/)
  assert.match(method, /自然日.*交易日/)
  assert.match(method, /安装目录/)
  if (step === 1) return call('read_strategy_records', {})
  assert.equal(value(1).strategies.length, 0, '取消的策略不应保存')
  if (input === clarify) return reply('想用哪条买卖规则？40 天按自然日还是交易日算？')
  const block = method.match(/```json\n([\s\S]+?)\n```/)
  assert.ok(block, '实际加载的 Skill 缺少完整请求')
  const request = JSON.parse(block[1])
  if (step === 2) return call('search_securities', { query: request.payload.securities[0].code })
  const listing = value(2)
  const security = (listing.data?.candidates ?? listing.candidates).find(
    (row: any) => row.code === '600519' && row.name === '贵州茅台',
  )
  assert.ok(security?.identity_version, '缺少目录核实的身份')
  const { code, name, entity_id, instrument_key, identity_version } = security
  request.payload.securities = [
    { code, name, security: { entity_id, instrument_key, identity_version } },
  ]
  const previewOnly = input.includes('先预览')
  if (previewOnly) {
    if (step === 3) {
      // Deliberately exercise one malformed preview. The next step reconstructs
      // the missing fill from the loaded example, without touching the filesystem.
      delete request.payload.rule.exits[0].fill
      return call('manage_strategy', request)
    }
    const error = value(3)
    assert.equal(error.status, 'invalid_request')
    assert.equal(error.phase, 'prepare')
    assert.match(error.error, /rule\.exits\[0\]\.fill/)
    if (step === 4) return call('manage_strategy', request)
    assert.equal(value(4).status, 'cancelled')
    if (step === 5) return call('read_strategy_records', {})
    assert.equal(value(5).strategies.length, 0)
    assert.equal(value(5).runs.length, 0)
    return reply('已取消预览，未保存策略，也未启动回测。')
  }
  if (step === 3) return call('manage_strategy', request)
  const created = value(3)
  assert.equal(created.run?.status, 'completed', '创建未完成')
  if (step === 4) return call('read_strategy_records', { strategy_id: created.strategy.id })
  const current = value(4).strategies[0]
  assert.equal(current.id, created.strategy.id)
  assert.ok(dates)
  if (step === 5)
    return call('manage_strategy', {
      action: 'backtest',
      payload: {
        strategy_id: current.id,
        revision: current.revision,
        start_date: dates[0],
        end_date: dates[1],
      },
    })
  const receipt = value(5)
  assert.equal(receipt.run?.status, 'completed', '回测未完成')
  if (step === 6) return call('read_strategy_records', { strategy_id: current.id })
  const records = value(6)
  assert.equal(records.strategies.length, 1)
  assert.ok(records.runs.some((r: any) => r.id === receipt.run.id && r.status === 'completed'))
  assert.equal(records.strategies[0].verification_status, 'insufficient')
  return reply('贵州茅台合成行情回测已完成，样本外成交不足，尚不能得出验证通过的结论。')
}

export function apply(ctx: Context) {
  const proof = process.env.HUOHUO_SKILLS_PROOF
  assert.ok(proof)
  const record = (data: object) => appendFile(proof, JSON.stringify(data) + '\n')
  const calls: string[] = []
  ctx.tools.guard(({ name }) => {
    calls.push(name)
    return undefined
  })
  ctx.on('approval/request', async (event, next) => {
    await record({ approval: event.toolName })
    return next()
  })
  class Fixture extends LlmAdapter {
    async listModels(provider: string) {
      return [
        { provider, id: 'controlled', name: '受控策略对话', inputModalities: ['text' as const] },
      ]
    }
    async resolveModel(provider: string, id: string) {
      return {
        provider,
        id,
        name: '受控策略对话',
        inputModalities: ['text' as const],
        context: { contextWindow: 128000 },
        defaultMaxTokens: 2048,
      }
    }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const title = options.purpose === 'session-title'
      let action
      try {
        action = title ? { name: '', args: {}, text: '贵州茅台策略回测' } : nextStep(options)
      } catch (error) {
        await record({ failed: String(error).slice(0, 350), calls })
        throw error
      }
      const { name, args, text } = action
      if (name) {
        const id = ToolCallId('strategy-' + crypto.randomUUID())
        const argumentsDelta = JSON.stringify(args)
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta }
        yield {
          type: 'block-end',
          index: 0,
          block: { type: 'tool-call', id, name, arguments: argumentsDelta },
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        if (!title) await record({ calls: calls.splice(0), text })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], new Fixture())
}
