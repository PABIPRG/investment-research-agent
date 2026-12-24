/** 实体确认受控回放：故意重用旧快照并传 reconfirm，核验不会二次发问。 */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '实体确认受控回放', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '实体确认受控回放', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '实体确认受控回放'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.content.some(b => b.type === 'text' && b.text.includes('实体回放 ')))
        assert.ok(start >= 0, '请输入“实体回放 原话 / 公司 / 多类型 / 未知”')
        const input = options.messages[start].content.filter(b => b.type === 'text').map(b => b.text).join('')
        const mode = input.split('实体回放 ')[1].trim()
        const query = ['公司','委托公司'].includes(mode) ? '科士达的公司资料' : mode === '多类型' ? '平安' : mode === '未知' ? '未知公司' : mode === '分类' ? '图标证券组；图标公司组；图标产业组；图标主题组；图标资金组；图标宏观组' : '我想关注下科士达的股票，现在它算是处于历史低位吧？'
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const value = (i: number) => JSON.parse(results[i].content.filter(b => b.type === 'text').map(b => b.text).join(''))
        if (!results.length) { name = 'resolve_research_scope'; args = { query: mode === '保存指数' ? '上证指数不高于3500点提醒我' : mode === '保存未支持指数' ? '中证500' : query } }
        else if (results.length <= 2 && (results.length === 1 || value(1).confirmations?.length)) {
          const snapshot = value(0).data
          name = 'confirm_research_entities'; args = { snapshot_id: snapshot.snapshot_id, version: snapshot.version, ...(results.length === 2 ? { reconfirm: true } : {}) }
        } else if (mode.startsWith('保存') && results.length >= 3 && results.length < 5) {
          const c = value(2).confirmations[0]
          name = 'create_mandate'
          args = {
            confirmation_id: c.confirmation_id, goal: mode === '保存指数' ? '上证指数不高于3500点时提醒我' : '受控回放：跟进报价', contact_note: '仅本地查看',
            scope: {entity_id: c.execution_entity_id ?? c.entity_id, exchange: c.exchange ?? 'SSE', operation: 'market_quote'},
            contact_rule: {mode: 'condition', condition: {type: 'numeric', metric: 'price',
              operator: '<=', threshold: mode === '保存指数' ? 3500 : 10}},
          }
        } else if (mode.startsWith('保存') && results.length === 5) {
          const a = value(3), b = value(4)
          const outcome = mode === '保存取消' ? a.saved === false && b.saved === false
            : mode === '保存未支持指数' ? a.http_status === 400 && b.http_status === 400 && a.detail?.includes('盘中点位')
            : a.ok && b.reused && a.request_key === b.request_key &&
              a.data?.mandate?.mandate_id === b.data?.mandate?.mandate_id
          const detail = mode === '保存取消' ? '已取消，未创建委托。'
            : mode === '保存未支持指数' ? a.detail : '已保存一项报价委托。重复请求已核对原记录。'
          text = outcome ? `回执验证通过（${mode}）${detail}` : '回执验证未通过'
          await appendFile(process.env.HUOHUO_SKILLS_PROOF!, JSON.stringify({mode, outcome, a, b}) + '\n')
        } else if (mode.startsWith('委托') && results.length === 3) {
          const c=value(2).confirmations[0]
          name='create_mandate';args={confirmation_id:c.confirmation_id,goal:'受控图标验收：查看对象资料',scope:{entity_id:c.execution_entity_id,exchange:c.exchange,operation:'company_profile'},contact_note:'仅本地合成验收，不运行研究或外部提醒'}
        } else {
          const receipt = value(Math.min(results.length - 1,2))
          const reused = results.length >= 3 && receipt.confirmations?.[0]?.confirmation_id === value(1).confirmations?.[0]?.confirmation_id
          const saved = results.length === 4 && value(3).ok && value(3).data?.mandate
          text = receipt.confirmations?.length ? `受控验收：已确认${receipt.confirmations[0].label}；旧快照重复调用${reused ? '复用同一回执' : '未完成复用'}。本轮使用合成目录，${saved ? '已保存本地合成委托，未执行研究或外部提醒' : '未查询真实行情或建立委托'}。` : '受控验收：本轮未确认对象，未创建委托，可补充名称后重试。'
          await appendFile(process.env.HUOHUO_SKILLS_PROOF!, JSON.stringify({ mode, query, session: options.sessionId, reused, receipt, ...(results.length===4?{mandate:value(3)}:{}) }) + '\n')
        }
      }
      if (name) {
        const id = ToolCallId('entity-clarity-' + crypto.randomUUID()), argumentsText = JSON.stringify(args)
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
