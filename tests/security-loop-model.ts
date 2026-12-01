/** Phase-two replay: native questions and persisted identity; no research or writes beyond confirmation. */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '证券身份受控回放', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '证券身份受控回放', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '证券身份受控回放'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.content.some(b => b.type === 'text' && b.text.includes('证券回放 ')))
        assert.ok(start >= 0, '请输入“证券回放 513180”等明确回放指令')
        const input = options.messages[start].content.filter(b => b.type === 'text').map(b => b.text).join('')
        const query = input.split('证券回放 ')[1].trim()
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const value = (i: number) => JSON.parse(results[i].content.filter(b => b.type === 'text').map(b => b.text).join(''))
        if (!results.length) { name = 'resolve_research_scope'; args = { query, mention_texts: [query] } }
        else if (results.length === 1) {
          const snapshot = value(0).data
          name = 'confirm_research_entities'; args = { snapshot_id: snapshot.snapshot_id, version: snapshot.version }
        } else {
          const receipt = value(1)
          text = '受控身份确认回执：' + JSON.stringify(receipt) + '。未建立委托或策略。'
          await appendFile(process.env.HUOHUO_SKILLS_PROOF!, JSON.stringify({ query, session: options.sessionId, receipt }) + '\n')
        }
      }
      if (name) {
        const id = ToolCallId('security-' + crypto.randomUUID()), argumentsText = JSON.stringify(args)
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsText }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsText } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], new Fixture())
}
