import type { Security } from './types.js'
export type SearchResult = {
  status: 'ok' | 'empty' | 'unavailable' | 'stale'
  usable_for_confirmation: boolean
  candidates: Security[]
  coverage?: 'complete' | 'partial' | 'none'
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
export function searchMessage(result: SearchResult): string {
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
  if (result.status === 'empty') return false
  if (result.status !== 'ok' || !result.usable_for_confirmation) return true
  return result.coverage === 'partial' && selectableSecurities(result).length === 0
}
