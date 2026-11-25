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
      const read = (index: number) => JSON.parse(results[index].content.filter(b => b.type === 'text').map(b => b.text).join(''))
      if (options.purpose !== 'session-title' && results.length < tools.length) {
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
      if (options.purpose !== 'session-title') {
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
