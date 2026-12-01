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
  return result.status === 'empty'
    ? '当前查询范围未找到匹配项，请换一个名称或代码。'
    : result.status === 'stale'
      ? '搜索资料已过期，请重试后再选择。'
      : result.status !== 'ok' || !result.usable_for_confirmation
        ? '证券资料暂时无法读取，请重试。'
        : result.coverage === 'partial'
          ? '部分来源暂不可用，以下候选来自可用来源。'
          : ''
}
export function canRetrySearch(result: SearchResult): boolean {
  return result.status !== 'empty' && (result.status !== 'ok' || !result.usable_for_confirmation)
}
