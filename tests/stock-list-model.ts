/** Use only the native confirmation receipts. Never choose an entity in the model. */
import type { Context } from '@deepseek-ai/cordis'
import {
  LlmAdapter,
  ToolCallId,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) {
      return [{ provider, id: 'controlled', name: '名单回放', inputModalities: ['text' as const] }]
    }
    async resolveModel(provider: string, id: string) {
      return {
        provider,
        id,
        name: '名单回放',
        inputModalities: ['text' as const],
        context: { contextWindow: 128000 },
        defaultMaxTokens: 2048,
      }
    }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let text = '未收到本轮确认结果'
      const start = options.messages.findLastIndex(
        (m) => m.role === 'user' && m.source?.kind === 'user',
      )
      const current = options.messages.slice(start + 1)
      const prompt = JSON.stringify(options.messages[start]?.content ?? [])
      if (process.env.HUOHUO_LIFECYCLE && options.purpose !== 'session-title') {
        if (prompt.includes('交付回放')) {
          const { createDeliverablesAdapter } = await import('./deliverables-model.js')
          yield* createDeliverablesAdapter().stream(options)
          return
        }
        if (/约定回放|模拟起点回放/.test(prompt)) {
          const { createSourceAdapter } = await import('./source-connections-model.js')
          yield* createSourceAdapter().stream(options)
          return
        }
      }
      const result = current.findLast(
        (m) =>
          m.role === 'user' &&
          m.content.some((b) => b.type === 'text' && b.text.includes('本轮原生对象确认结果')),
      )
      const block = result?.content.find((b) => b.type === 'text')
      if (options.purpose === 'session-title') text = '多股确认回放'
      else if (process.env.HUOHUO_LIFECYCLE && /公告委托回放|公告历史回放/.test(prompt)) {
        const history = prompt.includes('公告历史回放')
        const hits = current.filter((m) => m.role === 'tool')
        const value = (i: number) =>
          JSON.parse(
            hits[i].content
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join(''),
          )
        const name = (
          history
            ? ['list_mandates', 'get_mandate']
            : ['resolve_research_scope', 'confirm_research_entities', 'create_mandate']
        )[hits.length]
        if (name) {
          let payload = {}
          if (name === 'resolve_research_scope')
            payload = { query: '请帮我持续跟进影石创新的更正公告。', mention_texts: ['影石创新'] }
          if (name === 'confirm_research_entities') {
            const { snapshot_id, version } = value(0).data
            payload = { snapshot_id, version }
          }
          if (name === 'create_mandate') {
            const [c] = value(1).confirmations
            payload = {
              confirmation_id: c.confirmation_id,
              goal: '跟进影石创新的更正公告',
              scope: {
                entity_id: c.execution_entity_id,
                exchange: c.exchange,
                operation: 'announcements',
              },
              contact_note: '受控回放，仅在本地核对',
              contact_rule: {
                mode: 'condition',
                condition: { type: 'semantic', claim: '公司发布更正公告' },
              },
            }
          }
          if (name === 'get_mandate') {
            const row = value(0).data.items.find(
              (r: any) => r.revision.goal === '跟进影石创新的更正公告',
            )
            payload = { mandate_id: row.mandate.mandate_id }
          }
          const id = ToolCallId('filings-' + crypto.randomUUID()),
            args = JSON.stringify(payload)
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'tool-call', id, name, arguments: args },
          }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        if (history) {
          const rows = value(1).citations ?? []
          const item = rows.find(
            (r: any) =>
              r.original?.endsWith('orgId=synthetic&announcementId=2') && r.path === '/items/0',
          )
          text = item ? '已核对原文位置，' + item.label + '。' : '缺少更正公告原文位置。'
          if (
            !item &&
            !rows.length &&
            value(1).data?.executions?.length === 2 &&
            value(1).data.executions.every(
              (r: any) => r.result?.review_status === 'summary_only',
            ) &&
            !value(1).data.baseline &&
            !JSON.stringify(value(1)).includes('announcementId=')
          ) {
            text = '仅可查看历史摘要，无法完整复核。'
          }
        } else
          text = value(2).ok
            ? '公告委托已保存，待绑定来源。'
            : '保存未完成 ' + (value(2).http_status ?? value(2).error)
      } else if (/记账回放|自选回放|清零回放/.test(prompt)) {
        const watch = prompt.includes('自选回放')
        const clear = prompt.includes('清零回放')
        const hits = current.filter((m) => m.role === 'tool')
        const value = (i: number) =>
          JSON.parse(
            hits[i].content
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join(''),
          )
        const name = [
          clear ? 'read_investment_facts' : 'search_securities',
          'preview_investment_change',
          'commit_investment_change',
        ][hits.length]
        if (name) {
          let args: Record<string, unknown> = clear ? {} : { query: watch ? '81211' : '830799' }
          if (clear && hits.length === 1) {
            const { ticker, name, entity_id, instrument_key, identity_version } =
              value(0).data.holdings.find((row: any) => row.ticker === '920799')
            args = {
              command: 'holding',
              payload: {
                ticker,
                name,
                security: { entity_id, instrument_key, identity_version },
                quantity: 0,
                cost_price: null,
                effective_at: '2026-12-21T09:30:00+08:00',
                reason: '已核对券商余额',
              },
            }
          } else if (hits.length === 1) {
            const candidate = value(0).data?.candidates?.find(
              (r: any) => r.code === (watch ? '81211' : '920799'),
            )
            const { entity_id, instrument_key, identity_version } = candidate
            const security = { entity_id, instrument_key, identity_version }
            const selection = { ticker: candidate.code, name: candidate.name, security }
            args = watch
              ? {
                  command: 'watchlist',
                  payload: { ...selection, reason: '柜台回放', remove: false },
                }
              : {
                  command: 'trade',
                  payload: {
                    ...selection,
                    side: 'buy',
                    quantity: 1000,
                    price: 10,
                    fees: 5,
                    traded_at: '2025-09-30T10:00:00+08:00',
                    affects_holdings: true,
                  },
                }
          }
          if (hits.length === 2) args = { preview_id: value(1).data?.preview_id }
          const id = ToolCallId('ledger-' + crypto.randomUUID()),
            payload = JSON.stringify(args)
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: payload }
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'tool-call', id, name, arguments: payload },
          }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
          return
        }
        text = value(2).data?.saved
          ? '已保存回放记录'
          : value(2).saved === false
            ? '取消回放记录'
            : '回放结果待核实'
      } else if (block && block.type === 'text') {
        const value = JSON.parse(block.text)
        const ids = value.confirmations.map((c: any) => c.entity_id.split(':').at(-1))
        if (['002594,920185', '81211,00700'].includes(ids.join(','))) {
          const result = current.findLast((m) => m.role === 'tool')
          if (!result) {
            const args = JSON.stringify({
              confirmation_ids: value.confirmations.map((c: any) => c.confirmation_id),
              queries: ['announcement_search'],
              days: 7,
            })
            const id = ToolCallId('listed-' + crypto.randomUUID()),
              name = 'research_batch'
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
            yield {
              type: 'block-end',
              index: 0,
              block: { type: 'tool-call', id, name, arguments: args },
            }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          const response = JSON.parse(
            result.content
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join(''),
          )
          const rows = response.data?.records ?? []
          text =
            '公告回放 ' +
            (rows
              .map(
                (r: any) => r.code + ' ' + r.status + ' ' + (r.issuer_review?.status ?? 'primary'),
              )
              .join('、') || response.status)
        } else
          text =
            '受控回放已确认 ' +
            ids.length +
            ' 只，' +
            ids.join('、') +
            '。待核对 ' +
            (value.unresolved?.length ?? 0) +
            ' 只。'
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], new Fixture())
}
