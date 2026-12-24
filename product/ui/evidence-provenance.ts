import type { EvidenceContext, EvidenceRecord } from '../source-evidence.js'
import { researchToolCatalog } from '../tools/research-tools.generated.js'

export type EvidenceOrigin = 'external' | 'internal'
export const evidenceOriginLabel = { external: '外部数据', internal: '火火内部记录' } as const

const toolTitles = new Map<string, string>(
  researchToolCatalog.map(({ name, title }) => [name, title]),
)

export function evidenceToolTitle(id: string) {
  return id === 'query_market' ? '查询行情、新闻与市场扫描' : toolTitles.get(id)
}

// Exact saved adapter identifiers. The tool ID below identifies the fire tool,
// while these identifiers describe the upstream system that supplied its data.
const providers = new Map<string, string>([
  ['cninfo', '巨潮资讯'],
  ['sina', '新浪财经'],
  ['eastmoney', '东方财富'],
  ['eastmoney_delayed', '东方财富 · 延迟收盘参考'],
  ['tencent', '腾讯证券'],
  ['baostock', 'BaoStock'],
  ['akshare.stock_zh_index_spot_sina', '新浪财经'],
  ['akshare.stock_zh_index_daily', '新浪财经'],
  ['akshare.stock_financial_abstract', '新浪财经'],
  ['akshare.stock_board_industry_summary_ths', '同花顺'],
  ['akshare.stock_fund_flow_industry', '同花顺'],
  ['akshare.stock_fund_flow_concept', '同花顺'],
  ['akshare.stock_fund_flow_concept(即时)', '同花顺'],
  ['akshare.stock_sector_fund_flow_rank(地域资金流)', '东方财富'],
  ['akshare.stock_zt_pool_em', '东方财富'],
  ['akshare.stock_zt_pool_dtgc_em', '东方财富'],
  ['akshare.stock_zt_pool_strong_em', '东方财富'],
  ['akshare.stock_zt_pool_zbgc_em', '东方财富'],
  ['akshare.stock_info_global_em', '东方财富快讯'],
  ['akshare.stock_info_global_cls', '财联社'],
  ['akshare.stock_zh_a_spot_em（涨跌家数统计）', '东方财富'],
  ['akshare.stock_market_activity_legu', '乐咕乐股'],
  ['akshare.stock_zh_a_disclosure_report_cninfo', '巨潮资讯'],
  ['akshare.stock_notice_report', '东方财富'],
])

// These producers collect external data even when a receipt has no original URL.
const externalTools = new Set([
  'query_market',
  'market_overview_lookup',
  'sector_ranking_lookup',
  'sector_fund_flow_lookup',
  'limit_pool_lookup',
  'market_news_lookup',
  'announcement_search',
  'announcement_document_lookup',
  'official_document_search',
  'research_report_lookup',
  'research_report_document_lookup',
])

const externalExecutionOperations = new Set([
  'quote_snapshot',
  'financial_summary',
  'market_quote',
  'market_technical',
  'news',
  'announcements',
  'market_brief',
])

const internalSources = new Map([
  ['research_entities.repository', '火火实体资料库'],
  ['research_entities.gazetteers', '火火词典'],
  ['adapter.benchmark', '火火基准资料库'],
  ['adapter.store:local', '本实例数据'],
  ['huohuo-sidecar:strategy', '本实例策略研究记录'],
])

export function evidenceProvenance(
  record: EvidenceRecord,
  receipt: Record<string, unknown>,
  context?: EvidenceContext,
) {
  const toolId =
    context?.tool_id ?? (typeof receipt.tool_id === 'string' ? receipt.tool_id : undefined)
  const tool = toolId && evidenceToolTitle(toolId)
  const scope = receipt.scope as { kind?: string; operation?: string } | undefined
  const operation = scope?.operation
  const adapters = record.provider?.split(' + ') ?? []
  // The index arrays of this composite receipt are written exclusively by the Sina adapter.
  const indexAdapter = 'akshare.stock_zh_index_spot_sina'
  const sourceAdapters =
    toolId === 'market_overview_lookup' &&
    /^\/(indices|records)\/\d+$/.test(record.path) &&
    adapters.includes(indexAdapter)
      ? [indexAdapter]
      : adapters
  const upstream = [...new Set(sourceAdapters.flatMap((id) => providers.get(id) ?? []))]
  // The sidecar writes akshare.<method> as an adapter identifier for public collection.
  const savedAdapter =
    typeof receipt.source === 'string' &&
    receipt.source.split(' + ').some((id) => /^akshare\.[a-z][a-z0-9_]*(?:[（(]|$)/.test(id))
  const strategyRecord = scope?.kind === 'strategy' && operation === 'strategy_task'
  const localIndustryChain =
    (toolId === 'industry_chain_lookup' &&
      ['industry-chain:/graph/chain', 'industry-chain:/graph/entity'].includes(
        record.provider ?? '',
      )) ||
    (toolId === 'company_relationship_lookup' &&
      record.provider === 'research_entities.repository + industry-chain')
  // The directory lookup can merge public search candidates into the local repository.
  const internalName = strategyRecord
    ? '本实例策略研究记录'
    : localIndustryChain
      ? '本实例产业链资料'
      : toolId !== 'security_lookup' && sourceAdapters.length === 1
        ? internalSources.get(sourceAdapters[0])
        : undefined
  let origin: EvidenceOrigin | undefined
  if (!record.simulated) {
    if (internalName) origin = 'internal'
    else if (
      upstream.length ||
      savedAdapter ||
      (toolId && externalTools.has(toolId)) ||
      (!toolId && operation && externalExecutionOperations.has(operation))
    )
      origin = 'external'
  }
  return {
    origin,
    provider:
      origin === 'internal'
        ? internalName
        : origin === 'external'
          ? upstream.join('、') || undefined
          : undefined,
    tool,
    toolId,
    adapter: sourceAdapters.join(' + ') || undefined,
  }
}

export type EvidenceProvenance = ReturnType<typeof evidenceProvenance>
