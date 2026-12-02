/** Phase-three controlled model. Real tools/native confirmations, synthetic facts only. */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '证券投资受控回放', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '证券投资受控回放', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '证券投资受控回放'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.content.some(b => b.type === 'text' && b.text.includes('投资回放 ')))
        assert.ok(start >= 0, '请输入“投资回放 513180 / 查询 / 净值 / 恢复 / 修订”')
        const input = options.messages[start].content.filter(b => b.type === 'text').map(b => b.text).join('')
        const query = input.split('投资回放 ')[1].trim()
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const value = (i: number) => JSON.parse(results[i].content.filter(b => b.type === 'text').map(b => b.text).join(''))
        const step = results.length
        const sequences: Record<string, string[]> = {
          查询: ['read_investment_facts','read_investment_facts'],
          净值: ['search_securities','read_investment_facts'],
          恢复: ['search_securities','read_investment_facts'],
          修订: ['read_investment_facts','preview_investment_change','commit_investment_change','read_investment_facts'],
        }
        const seq = sequences[query] || ['resolve_research_scope','confirm_research_entities','fund_lookup','fund_performance_lookup','preview_investment_change','commit_investment_change','preview_investment_change','commit_investment_change','read_investment_facts','read_investment_facts']
        name = seq[step] || ''
        if (name === 'resolve_research_scope') args = { query, mention_texts: [query] }
        if (name === 'confirm_research_entities') { const s = value(0).data; args = { snapshot_id: s.snapshot_id, version: s.version } }
        if (name === 'fund_lookup') args = { code: query }
        if (name === 'fund_performance_lookup') args = { confirmation_id: value(1).confirmations[0].confirmation_id, days: 7 }
        if (name === 'preview_investment_change' && query !== '修订') {
          const c = value(1).confirmations[0]
          const security = { entity_id: c.entity_id, instrument_key: c.instrument_key, identity_version: c.identity_version }
          args = step === 4 ? { command: 'watchlist', payload: { ticker: query, name: c.label, reason: '阶段三合成双入口研究', remove: false, security } }
            : { command: 'trade', payload: { ticker: query, name: c.label, side: 'buy', quantity: 10, price: 2, fees: 0, traded_at: '2026-11-30T10:00:00+08:00', affects_holdings: true, security } }
        }
        if (name === 'preview_investment_change' && query === '修订') {
          const t = value(0).data.trades.find((x: any) => x.ticker === '513180' && !x.voided)
          assert.ok(t, '需先录入合成成交')
          args = { command: 'revision', payload: { trade_request_id: t.request_id, operation: 'amend', quantity: 20, affects_holdings: true, reason: '阶段三合成修订验证' } }
        }
        if (name === 'commit_investment_change') args = { preview_id: value(step - 1).data.preview_id }
        if (name === 'search_securities') args = { query: query === '净值' ? '净值冒价' : '恢复行情' }
        if (name === 'read_investment_facts') args = { include_account: query === '查询' ? step === 1 : ['净值','恢复'].includes(query) || step === 9 }
        if (!name) {
          text = '受控合成回放已结束：' + JSON.stringify(value(results.length - 1)) + '。真实模型与市场资料未验证。'
          await appendFile(process.env.HUOHUO_SKILLS_PROOF!, JSON.stringify({ query, session: options.sessionId, results: results.map((_, i) => value(i)) }) + '\n')
        }
      }
      if (name) {
        const id = ToolCallId('investment-' + crypto.randomUUID()), argumentsText = JSON.stringify(args)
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
