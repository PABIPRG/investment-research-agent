import type { ContactDecision, MandateView } from './model.js'
import { decisionContext } from './readable-model.js'

const metrics: Record<string, [string, string]> = {
  price: ['股价', ' 元'],
  pct_change: ['涨跌幅', '%'],
  volume_ratio: ['量比', ''],
  turnover: ['换手率', '%'],
  amount_yi: ['成交额', ' 亿元'],
  rsi_14: ['RSI(14)', ''],
  macd_hist: ['MACD 柱', ''],
}
const operators: Record<string, string> = {
  '<=': '不高于',
  '>=': '不低于',
  '<': '低于',
  '>': '高于',
  '==': '等于',
  '!=': '不等于',
}
/** Translate only the complete, known persisted grammar. Never evaluate conditions in the UI. */
function numericDetail(detail: string, points = false): string[] | undefined {
  const group = /^(any|all):(met|unmet)\((.*)\)$/.exec(detail)
  if (group) {
    const parts: string[] = []
    let depth = 0,
      start = 0
    for (let i = 0; i < group[3].length; i++) {
      const ch = group[3][i]
      if (ch === '(') depth++
      if (ch === ')') depth--
      if (depth < 0) return
      if (ch === ';' && depth === 0) {
        parts.push(group[3].slice(start, i).trim())
        start = i + 1
      }
    }
    if (depth !== 0) return
    parts.push(group[3].slice(start).trim())
    const children = parts.map((part) => numericDetail(part, points))
    if (children.some((child) => !child?.length)) return
    return children.map((child) => (child!.length === 1 ? child![0] : `（${child!.join('；')}）`))
  }
  const match =
    /^([a-z_][a-z_0-9]*)=(-?\d+(?:\.\d+)?) (<=|>=|==|!=|<|>) (-?\d+(?:\.\d+)?) -> (满足|不满足)$/.exec(
      detail,
    )
  if (!match || !Object.hasOwn(metrics, match[1])) return
  const [, metric, value, op, threshold, outcome] = match
  if (points && metric === 'price')
    return [`指数点位 ${value} 点，${outcome}“${operators[op]} ${threshold} 点”的条件`]
  const [name, unit] = metrics[metric]
  return [
    `${name} ${value}${unit}，${outcome === '满足' ? '达到' : '未达到'}${operators[op]} ${threshold}${unit}的条件`,
  ]
}
function readableReason(value?: string) {
  if (!value || /未调用模型|委托核心|^程序已|->|(?:any|all):|[a-z]+_[a-z]+/.test(value)) return
  return /[\u4e00-\u9fff]/.test(value) ? value : undefined
}
export function decisionPresentation(current: MandateView, d: ContactDecision) {
  const linked = decisionContext(current, d)
  const points = linked.result?.price_snapshot?.unit === 'point'
  const conditions = numericDetail(d.detail || '', points) || []
  const price = conditions.length && conditions.every((row) => row.startsWith('股价 '))
  const titles: Record<string, string> = {
    met: points ? '指数点位已达到提醒条件' : price ? '股价已达到提醒条件' : '本次已触发提醒条件',
    unmet: points
      ? '指数点位尚未达到提醒条件'
      : price
        ? '股价尚未达到提醒条件'
        : '本次未触发提醒条件',
    unknown: '资料不足，尚不能判断是否触发',
    error: '本次条件检查未完成',
  }
  const title =
    d.reason_code === 'scheduled_delivery'
      ? '本次研究结论待核对'
      : d.reason_code === 'due_reminder'
        ? '已到你约定的提醒时间'
        : titles[d.condition_result] || '本次判断状态待核对'
  const explanation = conditions.length
    ? '以下为这次记录保存的条件核对结果：'
    : (d.reason_code === 'scheduled_delivery'
        ? '缺少这次执行的可核对研究结果。'
        : readableReason(d.detail)) ||
      readableReason(linked.result?.judgements?.notable_change?.reason) ||
      (d.reason_code === 'due_reminder'
        ? '已到约定的提醒时间。'
        : d.condition_result === 'met'
          ? '记录显示条件已触发，但缺少具体条件明细，暂无法核对触发原因。'
          : d.condition_result === 'unmet'
            ? '记录显示条件未触发，但缺少具体条件明细，暂无法核对当次数值。'
            : '资料不足或检查失败，条件结果待核对。')
  let next =
    d.condition_result === 'unmet'
      ? '本次无需回复。'
      : d.condition_result === 'met'
        ? '已满足提醒条件，可核对下方依据后决定是否操作；如需解读影响，可直接问火火。'
        : d.condition_result === 'error'
          ? '本次条件检查未能完成，可直接带这条记录问火火，帮你查明原因或重新核对。'
          : '本次获取到的行情或资料还不完整，暂时无法确认是否触发；可直接带这条记录问火火，帮你查明原因。'
  if (['scheduled_delivery', 'due_reminder'].includes(d.reason_code))
    next = '可查看本次提醒内容；需要调整时间或范围时，可修改约定。'
  if (
    d.condition_result === 'unmet' &&
    current.mandate.status === 'tracking' &&
    current.monitoring?.enabled
  )
    next += '委托仍生效，后续按当前约定继续跟踪。'
  return { title, explanation, conditions, next, linked }
}
