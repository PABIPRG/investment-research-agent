import { mandateName } from '../business-model.js'
import { mandateCode, type MandateView } from './model.js'
import { mandatePriority, mandateSituation, matchesStatus } from './situation.js'
import { mandateTerms } from './terms.js'
import { matchesTrigger } from './triggers.js'

const exchanges: Record<string, string> = { sh: 'sse', sz: 'szse', bj: 'bse', hk: 'hkex' }

function normalize(text?: string | null) {
  return (text ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

// Keep codes as strings. Unqualified digits can narrow by prefix; a market must agree with the scope.
function codeQuery(word: string) {
  const parts = /^(?:([a-z]+)[.:]?)?(\d{1,6})(?:[.:]([a-z]+))?$/.exec(word)
  if (!parts || (parts[1] && parts[3])) return
  const market = parts[1] || parts[3]
  if (market && !Object.hasOwn(exchanges, market) && !Object.values(exchanges).includes(market))
    return
  return { digits: parts[2], exchange: exchanges[market] || market }
}

function keywords(query: string) {
  const words = query
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\((\d{5,6}(?:\.[a-z]+)?)\)/g, ' $1 ')
    .trim()
    .replace(/(\d)\s+(?=[元点%](?:\s|$))/g, '$1')
    .replace(/(^|\s)(\d{5,6})(?!元|点)(?=\p{Script=Han})/gu, '$1$2 ')
    .split(/\s+/)
    .filter(Boolean)
  return [...new Set(words)].map((word) => ({ word, code: codeQuery(word) }))
}

// A substring of a number or a negated comparison is not the same condition.
function containsCondition(condition: string, word: string) {
  let offset = condition.indexOf(word)
  while (offset >= 0) {
    const before = condition[offset - 1] || ''
    const after = condition[offset + word.length] || ''
    if (
      !(before === '不' && /^(高于|低于|等于)/.test(word)) &&
      !(/[\d.-]/.test(before) && /^\d/.test(word)) &&
      !(/\d$/.test(word) && /[\d.]/.test(after))
    )
      return true
    offset = condition.indexOf(word, offset + 1)
  }
  return false
}

type Terms = ReturnType<typeof mandateTerms>
type Query = ReturnType<typeof keywords>
type Hit = { score: number; reason?: string }

function match(item: MandateView, terms: Terms, query: Query): Hit | undefined {
  if (!query.length) return { score: 0 }
  const { scope, goal } = item.revision
  const label = mandateName(item)
  const name = label === '名称待补充' ? '' : normalize(label)
  const code = normalize(mandateCode(item))
  const exchange = normalize(scope.exchange)
  const topic = normalize(terms.topic)
  const rule = item.effective_rule?.condition
  const condition =
    rule?.type === 'semantic' && rule.claim === 'notable_change'
      ? ''
      : normalize(terms.confirmedCondition)
  const metric = normalize(scope.metric)
  const target = normalize(goal)
  const price = item.execution_mode === 'program_price'

  function field(word: string): Hit | undefined {
    if (topic !== '已保存的研究范围' && topic.includes(word)) return { score: 4 }
    const shown = !price && target.includes(word)
    if (metric.includes(word))
      return { score: 4, reason: shown ? undefined : '指标 · ' + scope.metric }
    if (containsCondition(condition, word))
      return {
        score: 3,
        reason: price || shown ? undefined : '提醒条件 · ' + terms.confirmedCondition,
      }
    // A price revision may still carry the original instruction with a superseded threshold.
    if (price && /[\d%]|高于|低于|等于|以上|以下|达到|超过|跌破|涨至|跌至/.test(word)) return
    if (target.includes(word))
      return { score: 2, reason: price ? '委托原文含“' + word + '”' : undefined }
  }

  // Join a known name suffix and a complete keyword (“茅台止损”) without fuzzy single-character matches.
  function withName(word: string) {
    for (let n = Math.min(name.length, word.length - 2); n >= 2; n--) {
      if (!name.endsWith(word.slice(0, n))) continue
      const hit = field(word.slice(n))
      if (hit) return { score: 6, reason: hit.reason }
    }
  }

  // Each term contributes once. Identity outranks purpose and metrics, then conditions and free text.
  let score = 0
  const reasons = new Set<string>()
  for (const term of query) {
    if (term.code) {
      if (term.code.exchange && term.code.exchange !== exchange) return
      if (!code.startsWith(term.code.digits)) return
      score += code === term.code.digits ? 10 : 7
      continue
    }
    const { word } = term
    if (word === code || name.includes(word)) {
      score += word === code || word === name ? 10 : name.startsWith(word) ? 8 : 7
      continue
    }
    const hit = withName(word) ?? field(word)
    if (!hit) return
    score += hit.score
    if (hit.reason) reasons.add(hit.reason)
  }
  return { score, reason: [...reasons].join(' · ') || undefined }
}

/** Search only the loaded summaries. Detail links and commands always resolve against the full snapshot. */
export function mandateList(items: MandateView[], text: string, filter: string, trigger: string) {
  const query = keywords(text)
  const matches = items.flatMap((item) => {
    const terms = mandateTerms(item)
    const hit = match(item, terms, query)
    return hit ? [{ item, terms, ...hit }] : []
  })
  const pending = matches.filter(
    ({ item }) => matchesStatus(item, 'needs_action') && matchesTrigger(item, trigger),
  ).length
  const byStatus = matches.filter(({ item }) => matchesStatus(item, filter))
  const rows = byStatus
    .filter(({ item }) => matchesTrigger(item, trigger))
    .map((row) => {
      const situation = mandateSituation(row.item)
      return { ...row, situation, rank: mandatePriority(row.item, situation) }
    })
    .sort((a, b) => b.score - a.score || a.rank - b.rank)
  return { matched: matches.length, pending, statusRows: byStatus.map(({ item }) => item), rows }
}
