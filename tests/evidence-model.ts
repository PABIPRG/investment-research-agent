/** Fixed local-only scenario for streaming references; no real investment conclusions. */
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  assert.ok(process.env.HUOHUO_SKILLS_PROOF)
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '出处受控回放', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '出处受控回放', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const start = options.messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'user')
      const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
      const tools = ['market_overview_lookup', 'market_news_lookup', 'sector_ranking_lookup']
      let text = '出处受控回放'
      const motion = process.env.HUOHUO_MOTION_UAT === '1' && options.purpose !== 'session-title'
      if (motion && !results.length) {
        const calls = [
          ['financials_lookup', { confirmation_id: 'fixture-a', periods: 3 }],
          ['announcement_search', { confirmation_id: 'fixture-a', days: 7 }],
          ['research_batch', { confirmation_ids: ['fixture-a', 'fixture-b'], queries: ['financials_lookup'] }],
          ['ask_user_question', { timeout: -1, questions: [{
            id: 'next', header: '接着看什么', question: '你想先核对哪项数据？',
            options: [{ label: '现金流' }, { label: '利润' }],
          }] }],
        ] as const
        const turn = options.messages.filter(m => m.role === 'user' && m.source?.kind === 'user').length
        const [name, args] = calls[(turn - 1) % calls.length]
        const id = ToolCallId('motion-' + crypto.randomUUID()), json = JSON.stringify(args)
        await new Promise(resolve => setTimeout(resolve, 1600))
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: json }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: json } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      const read = (index: number) => JSON.parse(results[index].content.filter(b => b.type === 'text').map(b => b.text).join(''))
      if (motion) text = '合成动作验收结束，没有真实研究结论。'
      else if (options.purpose !== 'session-title' && results.length < tools.length) {
        const id = ToolCallId('evidence-' + crypto.randomUUID()), name = tools[results.length]
        if (results.length) {
          text = `市场概览已返回[市场概览](${read(0).citations[0].href})，继续核对其他资料。\n\n`
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'block-end', index: 0, block: { type: 'text', text } }
          await new Promise(resolve => setTimeout(resolve, 2000))
        }
        const index = results.length ? 1 : 0
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index, id, name, argumentsDelta: '{}' }
        yield { type: 'block-end', index, block: { type: 'tool-call', id, name, arguments: '{}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      if (!motion && options.purpose !== 'session-title') {
        text = `这是合成验收。市场概览显示指数样例[市场概览](${read(0).citations[0].href})，海外市场波动仅作线索[海外市场快讯](${read(1).citations[1].href})。\n\n`
          + Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 项核对：这段合成分析用于验证长回答中的引用跳转，不代表真实投研结论。\n\n`).join('')
          + `相同快讯再次引用[海外市场快讯](${read(1).citations[1].href})。`
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      for (const part of text.match(/.{1,70}/gs) ?? []) {
        options.signal?.throwIfAborted()
        yield { type: 'text-delta', index: 0, text: part }
        if (options.purpose !== 'session-title') await new Promise(resolve => setTimeout(resolve, 400))
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], new Fixture())
}
