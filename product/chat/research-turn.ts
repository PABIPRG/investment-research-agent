/** This is a restriction on a confirmed receipt. It never supplies an identity or a data grant. */
const exchanges = ['SSE', 'SZSE', 'BSE', 'HKEX'] as const
type Exchange = typeof exchanges[number]
type MarketScope = 'primary' | 'issuer' | 'CN' | 'restricted' | Exchange | `${Exchange}+${string}`
type Turn = {
  scope: MarketScope
  signal: AbortSignal
  messageId?: string
  disclosures?: 'primary' | 'issuer'
}
const active = new WeakMap<object, Turn>()

// Each instruction narrows the current set. Excluding one venue must never
// implicitly select a different market, or turn on issuer expansion.
const directives =
  /(不要|不必|不用|不看|不查|不含|排除|忽略|别看|别查|无需|不考虑|不包括|不需要|不想)|只(?:想|要|需|能|看|查|分析|研究|用|读|关注|考虑|核对|比较|包含|参考|查询|限)|仅|限于|单独/g

// Apply exclusions even when the caller is reusing an old confirmation.
// “A股不看港股” has a following object, whereas “港股不看” does not.
const venue = '(?:沪深京?|上交所|深交所|北交所|[沪深京]市|沪股|深股|境内|内地|A股|港交所|香港|港股|H股)(?:市场)?'
const group = venue + '(?:(?:和|与|及|、)' + venue + ')*'
const negative = '(?:不看|不查|不考虑|不纳入|不包括|不联读|(?:不要|不用|不必|无需|别)(?:看|查|联读|考虑|纳入|查询)?)'
const excluded = new RegExp(
  '除(?:了)?(' + group + ')(?:以|之)?外|(' + group + ')(?:都|也)?(?:除外|以外|之外|除去|排除在外|' +
  '(?:暂时|暂|先)?(?!' + negative + venue + ')' + negative + ')',
  'gi',
)

export function withoutExcludedMarkets(query: string, exclude?: (names: string) => void) {
  return query.replace(excluded, (_, before, after) => {
    exclude?.(before ?? after)
    return ''
  })
}

function venues(target: string): Set<Exchange> {
  const result = new Set<Exchange>()
  if (/沪深|上交所|沪市|沪股/.test(target)) result.add('SSE')
  if (/沪深|深交所|深市|深股/.test(target)) result.add('SZSE')
  if (/北交所|京市|沪深京/.test(target)) result.add('BSE')
  if ((!result.size && /境内|内地|A股/.test(target)) ||
      /(?:^|[与和及、])(?:境内|内地|A股)(?:[与和及、]|$)/.test(target))
    for (const market of exchanges) if (market !== 'HKEX') result.add(market)
  if (/港交所|香港|港股|H股/.test(target)) result.add('HKEX')
  return result
}

export function userResearchScope(query: string): MarketScope {
  const text = query.normalize('NFKC').toUpperCase().replace(/\s+/g, '')
  let selected: Exchange[] = [...exchanges]
  let limited = false
  for (const original of text.split(/[,。!?;:]|但是|不过|同时/)) {
    const clause = withoutExcludedMarkets(original, names => {
      limited = true
      const blocked = venues(names)
      selected = selected.filter(m => !blocked.has(m))
    })
    const parts = [...clause.matchAll(directives)]
    for (const [i, match] of parts.entries()) {
      limited = true
      const start = match.index + match[0].length
      const targets = venues(clause.slice(start, Math.min(start + 24, parts[i + 1]?.index ?? clause.length)))
      if (targets.size) selected = selected.filter(m => match[1] ? !targets.has(m) : targets.has(m))
    }
  }
  if (!selected.length) return 'restricted'
  if (selected.length === 3 && !selected.includes('HKEX')) return 'CN'
  if (selected.length < exchanges.length) return selected.join('+') as MarketScope
  if (limited || text.length > 2000 || /单个市场|本市场|本柜台|[<>{}]/.test(text)) return 'primary'
  return /A\+H|AH股|两地|联读|公司披露|公告|财报|报表|盈利|利润|营收|业绩|年报|季报|半年报|基本面|发生了什么|有(?:什么|哪些|没有)(?:新)?(?:变化|消息|进展)/.test(
    text,
  )
    ? 'issuer'
    : 'primary'
}

export function bindResearchTurn(agent: object, signal: AbortSignal, query: string, messageId?: string) {
  const previous = active.get(agent)
  const scope = userResearchScope(query)
  // DSH runs pre-step again after a tool returns. Keep only this message's
  // optional narrowing, without storing the original text or any receipt.
  if (previous?.signal === signal && previous.messageId === messageId && previous.scope === scope) return
  active.set(agent, { signal, scope, messageId })
}

export function disclosureChoice(agent: object) {
  const turn = active.get(agent)
  if (!turn || turn.scope !== 'issuer' || turn.disclosures || turn.signal.aborted) return
  return (both: boolean) => {
    if (active.get(agent) !== turn || turn.signal.aborted) throw Error('当前对话已变化，请重新核对研究范围。')
    // Concurrent answers may further narrow a turn, never reopen a market.
    if (turn.disclosures !== 'primary') turn.disclosures = both ? 'issuer' : 'primary'
  }
}

export function researchHeaders(agent?: object): Record<string, string> {
  const row = agent && active.get(agent)
  return row && !row.signal.aborted && row.scope !== 'primary' && row.disclosures !== 'primary'
    ? { 'X-Huohuo-Research-Scope': row.scope }
    : {}
}

// A user's list can contain names, notes and six-digit amounts in any order.
// Chat always compares locally. Only the dedicated search form can opt into hints.
export function directoryHeaders(agent: object): Record<string, string> {
  return { ...researchHeaders(agent), 'X-Huohuo-Directory-Mode': 'catalog' }
}
