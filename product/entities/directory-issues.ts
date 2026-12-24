/** Only these local directory controls may be opened from a lookup failure.
 * Never take a navigation target or a command from an answer or model text. */
export const directoryNames = {
  mainland: '沪深证券名录',
  bse: '北交所证券名录',
  hkex: '港股证券名录',
  eastmoney: '基金名录',
} as const
export type DirectorySource = keyof typeof directoryNames
const reasons = {
  upstream_disabled: '已停用',
  disabled: '所在的连接已停用',
  expired: '的使用期限已过',
  not_started: '的使用期限尚未开始',
  deny: '的查询权限受限',
  unknown: '的使用范围待确认',
  fields: '的可用字段受限',
} as const
type DirectoryIssue = { upstream: DirectorySource; reason: keyof typeof reasons }

export function directoryIssues(value: unknown): DirectoryIssue[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (item): item is DirectoryIssue =>
        typeof item?.upstream === 'string' &&
        Object.hasOwn(directoryNames, item.upstream) &&
        typeof item.reason === 'string' &&
        Object.hasOwn(reasons, item.reason),
    )
    .map(({ upstream, reason }) => ({ upstream, reason }))
}
export function directoryMessage(issues: DirectoryIssue[]) {
  return [
    ...new Set(issues.map((item) => directoryNames[item.upstream] + reasons[item.reason])),
  ].join('，')
}
export function directorySources(issues: DirectoryIssue[]) {
  return [...new Set(issues.map((item) => item.upstream))].sort()
}
const prefix = 'hh-directory:v1:'
export function directoryQuestionId(issues: DirectoryIssue[]) {
  return prefix + directorySources(issues).join(',')
}
export function pendingDirectory(pending: unknown) {
  const request = pending as { key?: unknown; questions?: { id?: unknown }[] } | undefined
  if (
    typeof request?.key !== 'string' ||
    !Array.isArray(request.questions) ||
    request.questions.length !== 1
  )
    return
  const id = request.questions[0]?.id
  if (typeof id !== 'string' || !id.startsWith(prefix)) return
  const sources = id.slice(prefix.length).split(',')
  if (
    sources.length > Object.keys(directoryNames).length ||
    new Set(sources).size !== sources.length ||
    !sources.every((key) => Object.hasOwn(directoryNames, key))
  )
    return
  return { key: request.key, sources: sources as DirectorySource[] }
}
