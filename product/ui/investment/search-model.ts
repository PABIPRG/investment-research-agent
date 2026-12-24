import type { Security } from './types.js'
import { securityMarketLabel } from '../../entities/presentation.js'
import { directoryIssues, directoryMessage } from '../../entities/directory-issues.js'
export type SearchResult = {
  directory_issues?: unknown
  status: 'ok' | 'empty' | 'unavailable' | 'stale' | 'unresolved'
  usable_for_confirmation: boolean
  candidates: Security[]
  coverage?: 'complete' | 'partial' | 'none'
  sources?: {
    market?: string
    status: string
    fetched_at?: number | string | null
    reason?: string
  }[]
}
export type SelectionPurpose = 'holding' | 'trade' | 'watchlist' | 'strategy'

export function selectionRestriction(row: Security, purpose: SelectionPurpose) {
  const market = row.exchange
  if (market !== 'BSE' && market !== 'HKEX') return ''
  if (purpose === 'strategy') return '当前策略不支持北交所和港股，请选择沪深证券。'
  if (market === 'HKEX' && purpose !== 'watchlist') return '港股可以加入自选和研究，暂不支持记账。'
  if (
    !row.entity_id ||
    !row.identity_version ||
    row.instrument_key !== market + ':' + row.code ||
    row.attributes?.identity_status === 'conflict' ||
    row.usable_for_confirmation === false ||
    (row.expires_at != null && row.expires_at * 1000 <= Date.now())
  ) {
    return '名录身份不完整或已过期，请重新搜索。'
  }
  return ''
}

export function counterNote(row: Security) {
  const attrs = row.attributes
  if (row.exchange === 'BSE' && typeof attrs?.previous_code === 'string')
    return '原代码 ' + attrs.previous_code
  if (row.exchange !== 'HKEX' || !Array.isArray(attrs?.counter_codes)) return ''
  const peer = attrs.counter_codes.find((code) => code !== row.code)
  return peer ? '同股' + (peer.startsWith('8') ? '人民币' : '港币') + '柜台 ' + peer : ''
}

export function marketLabel(row: Security) {
  return securityMarketLabel(row.exchange, row.attributes?.currency ?? row.currency, row.market)
}
export function selectableSecurities(result: SearchResult): Security[] {
  return result.status === 'ok' && result.usable_for_confirmation
    ? result.candidates.filter(
        (candidate) =>
          candidate.usable_for_confirmation !== false &&
          (candidate.expires_at == null || candidate.expires_at * 1000 > Date.now()),
      )
    : []
}
export function setupIssues(result: SearchResult) {
  return result.status === 'unavailable' && !result.candidates.length
    ? directoryIssues(result.directory_issues)
    : []
}
export function searchMessage(result: SearchResult): string {
  const issues = setupIssues(result)
  if (issues.length) return directoryMessage(issues) + '，暂时无法核对该证券。'
  if (result.status === 'unresolved')
    return '当前名录未能核对该名称，港股中文简称可能不全，请补充证券代码。'
  const failed = result.sources?.find((s) => s.reason && s.status !== 'ok')
  if (failed && !selectableSecurities(result).length) {
    const date = typeof failed.fetched_at === 'number' ? new Date(failed.fetched_at * 1000) : null
    const time =
      date && Number.isFinite(date.getTime())
        ? '。上次核实于 ' + date.toLocaleString('zh-CN', { hour12: false })
        : ''
    return failed.reason + time + '。请重试后再选择。'
  }
  if (result.status === 'empty') return '当前查询范围未找到匹配项，请换一个名称或代码。'
  if (result.status === 'stale') return '搜索资料已过期，请重试后再选择。'
  if (result.status !== 'ok' || !result.usable_for_confirmation) {
    return '证券资料暂时无法读取，请重试。'
  }
  if (selectableSecurities(result).length > 0) return ''
  return result.coverage === 'partial'
    ? '部分来源暂不可用，当前未找到可确认匹配项，请重试。'
    : '当前查询范围未找到匹配项，请换一个名称或代码。'
}
export function canRetrySearch(result: SearchResult): boolean {
  if (result.status === 'empty' || result.status === 'unresolved') return false
  if (result.status !== 'ok' || !result.usable_for_confirmation) return true
  return result.coverage === 'partial' && selectableSecurities(result).length === 0
}
