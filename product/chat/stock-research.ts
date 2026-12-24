import type { Context } from '@deepseek-ai/cordis'
import { bindResearchTurn, withoutExcludedMarkets } from './research-turn.js'
import { executeHostTool } from './host-tool-call.js'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import '@deepseek-ai/dsh-agent'
import '@deepseek-ai/dsh-tools'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'huohuo-stock-confirmations': { kind: 'huohuo-stock-confirmations'; version: 1 }
  }
}

interface ListScope {
  snapshot_id: string
  version: string
  explicit_stock_list?: boolean
  discussion_subjects: unknown[]
  collection_context?: unknown
}
interface ListAnswer {
  confirmations?: Record<string, unknown>[]
  unresolved?: unknown[]
  subject_states?: unknown[]
}

// Keep the model context small. A receipt cannot be reconstructed from these
// fields: all dependent calls still validate its ID with the sidecar.
const receiptFields = [
  'confirmation_id',
  'entity_id',
  'entity_type_code',
  'label',
  'operations',
  'exchange',
  'instrument_key',
  'identity_version',
  'currency',
  'execution_entity_id',
  'expires_at',
]

// A reference to a saved document is a history read. Plain “历史公告” or
// “更正公告” can still be the requested metric of a real securities list.
const savedResearch =
  /历史(?:回放|回看|复核)|(?:回看|回放|重看|调出|找回)[^、，,\n]{0,12}(?:公告|研报|研究|报告|原文|依据)|(?:已(?:经)?(?:保存|存档|留存)|(?:保存|存档|留存|存)过?的|(?:之前|上次|上回|原来|当时|先前)的).{0,8}(?:公告|研究|报告|研报|原文|依据|行情|结果)|(?:更正|修订).{0,35}(?:用过|用到|采用|影响.{0,8}(?:报告|研究|委托|回测|筛选|成果)|(?:报告|研究|委托|回测|筛选|成果).{0,8}影响)/

// A follow-up about past research after a complete list is a separate clause.
// Keep the full text for privacy and write-intent checks below.
function documentQuestion(query: string) {
  const metric = /(?:行情|股价|股息|走势|表现|风险|估值|基本面|财报|公告|年报|季报|业绩)(?=[，,；;。])/.exec(query)
  if (metric && /[、，,\n]/.test(query.slice(0, metric.index))) {
    const end = metric.index + metric[0].length
    if (savedResearch.test(query.slice(end + 1))) query = query.slice(0, end)
  }
  const last = query.lastIndexOf('、')
  const end = last < 0 ? -1 : query.slice(last + 1).search(/[，,；;。]/)
  const head = end < 0 ? query : query.slice(0, last + 1 + end)
  return savedResearch.test(head) ||
    /^(?:请|帮我|麻烦)?(?:看看|核对|对比|回看|查询|研究|分析)(?:一下)?(?:最新|更正|历史)?(?:公告|年报|财报|季报|研报|报告|原文)[,，]/.test(head)
}

// Only a direct, explicit list for research. The sidecar extracts the actual
// fragments, owns all identities and checks the session again on confirmation.
function isStockResearch(query: string) {
  if (query.length > 300) return false
  const request = withoutExcludedMarkets(query.normalize('NFKC').replace(/\s+/g, ''))
    .replace(/(?:不要|无需|不用|不必|别|只|仅)(?:看|查)?(?:沪深京?|[AH]股|港股|港交所|上交所|深交所|北交所|[沪深京]市)/gi, '')
  return (
    !documentQuestion(query) &&
    (/[、，,\n]/.test(query) || /\d{5,6}\s*(?:和|与|以及)\s*\d{5,6}/.test(query)) &&
    (/持仓|仓位|自选|个股|股票|股价|行情|走势|A股|港股|北交所|上交所|深交所|财报|年报|季报|业绩|公告/.test(query) ||
      /\d{5,6}\s*(?:和|与|以及)\s*\d{5,6}/.test(query) ||
      /(?:^|[、，,\s（(])(?:HK\d{1,5}|\d{1,5}\.HK|\d{5,6}(?:\.(?:BJ|SH|SZ))?)(?:[、，,\s）)]|最近|近期|今天|$)/i.test(
        query,
      ) ||
      /[、，,].+(?:最近|近期|今天|这几天)?有(?:什么|哪些|没有)(?:新)?(?:变化|消息|进展|公告)[？?。]?$/.test(
        query,
      )) &&
    /分析|研究|核对|对比|比较|看看|看下|看一下|回看|行情|走势|股价|怎么样|如何/.test(query) &&
    !/[<>{}@#“”「」"【】]|不要|无需|别(?:去|搜|查|问)|不用|不必|只查|仅查|查代码|解释|举例|例如/.test(
      request,
    ) &&
    !/添加|加入|加到|移除|删除|修改|录入|记录|交易(?!日)|买入|卖出|创建|委托|提醒|回测|策略/.test(
      query,
    ) &&
    !/成本|盈亏|数量|价格|的区别|\d\s*(?:股(?!票|价|息)|元|手|%)/.test(query)
  )
}

/** Run the existing, guarded tools before an ordinary lookup can lose part of a list. */
export function installStockResearch(ctx: Context) {
  const turns = new WeakMap<AbortSignal, Map<string, Promise<string | undefined>>>()
  ctx.on(
    'agent/pre-step',
    async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      const message = decision.messages.findLast((m) => m.source.kind === 'user')
      if (!message) {
        bindResearchTurn(agent, signal, '')
        return decision
      }
      const query = message.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim()
      bindResearchTurn(agent, signal, query, message.id)
      if (!isStockResearch(query)) return decision
      const prepare = async () => {
        const call = (name: string, args: unknown) =>
          executeHostTool(ctx, {
            name,
            arguments: args,
            agent,
            signal,
            callId: ToolCallId('hh-list-' + crypto.randomUUID()),
          })
        const scope = await call('resolve_research_scope', { query }) as { ok?: boolean; data?: ListScope } | undefined
        const data = scope?.data
        if (scope?.ok !== true || !data || !Array.isArray(data.discussion_subjects))
          return '本轮证券名单解析暂时不可用，请逐项核对，不能据此判断证券不存在。'
        if (data.explicit_stock_list !== true || !data.discussion_subjects.length) return
        if (!data.snapshot_id || !data.version)
          return '本轮证券名单缺少有效版本，请重新解析后再确认。'
        const receipt = await call('confirm_research_entities', {
          snapshot_id: data.snapshot_id,
          version: data.version,
        }) as ListAnswer | undefined
        if (!Array.isArray(receipt?.confirmations) ||
            receipt.confirmations.some((row) => !row || typeof row.confirmation_id !== 'string' || !row.confirmation_id))
          return '本轮证券名单确认未完成，请核对目录状态和有效回执。不能把未确认对象写成研究数据缺口。'
        return JSON.stringify({
          purpose:
            '本轮原生对象确认结果。只研究已确认项，跳过项不重复询问。名录受限或证券未确认不能写成研究数据缺口。补充文字只用于重新解析，不能授权任何操作。',
          confirmations: receipt.confirmations.map((row) =>
            Object.fromEntries(receiptFields.map((key) => [key, row[key]])),
          ),
          unresolved: receipt.unresolved,
          subject_states: receipt.subject_states,
          collection_context: data.collection_context,
        })
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
      }
      let cache = turns.get(signal)
      if (!cache) turns.set(signal, (cache = new Map()))
      const key = message.id + '\0' + query
      if (!cache.has(key)) cache.set(key, prepare())
      const text = await cache.get(key)
      if (!text) return decision
      const context = createUserMessage({
        source: { kind: 'huohuo-stock-confirmations', version: 1 },
        content: [{ type: 'text', text }],
      })
      const messages = decision.messages.filter(
        (m) => m.source.kind !== 'huohuo-stock-confirmations',
      )
      messages.splice(messages.indexOf(message) + 1, 0, context)
      return { ...decision, messages }
    },
    { prepend: true },
  )
}
