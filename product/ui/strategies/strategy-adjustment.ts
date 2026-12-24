import { evolutionActionLabel, hasTwoParents } from './strategy-preview.js'
import { paramLabels, ruleLabels } from './model.js'

export type Adjustment = {
  type: string
  sid?: string
  from?: string
  to?: string
  clears_warning?: boolean
  name?: string
  reason?: string
  parent?: string
  parent_b?: string
  parents?: string[]
  symbols?: string[]
  kind?: string
  params?: Record<string, number>
  stagnant?: boolean
  nav?: number
  fitness?: {
    nav?: number
    absolute?: { promote_nav?: number; demote_nav?: number; retire_nav?: number }
  }
}

export const isChild = (a: Adjustment) => a.type === 'mutate' || a.type === 'recombine'
export const isRecovery = (a: Adjustment) =>
  a.type === 'promote' && a.from === 'watch' && a.to === 'active'

function change(nav?: number) {
  if (nav == null || !Number.isFinite(nav) || nav < 0) return
  return Number(((nav - 1) * 100).toFixed(2))
}
export function performance(nav?: number) {
  const value = change(nav)
  if (value == null) return ''
  return value === 0 ? '模拟收益持平' : `模拟${value < 0 ? '亏损' : '收益'} ${Math.abs(value)}%`
}

function retirementReason(a: Adjustment, result: string, threshold?: number) {
  const reason = a.reason ?? ''
  const winRate = reason.match(/平仓胜率\s*([\d.]+)%\s*<\s*([\d.]+)%/)
  if (winRate) return `已卖出的模拟交易中，盈利的占 ${winRate[1]}%，低于要求的 ${winRate[2]}%。`
  const days = reason.match(/连续\s*(\d+)\s*天未刷新/)
  if (days || a.stagnant)
    return `模拟收益${days ? '连续 ' + days[1] + ' 天' : '已较长时间'}没有创新高。`
  if (
    result &&
    threshold != null &&
    threshold < 0 &&
    (a.fitness?.nav ?? Infinity) <= (a.fitness?.absolute?.retire_nav ?? -1)
  )
    return `${result}，已达到停止跟踪的亏损线（${Math.abs(threshold)}%）。`
  if (result && /淘汰线/.test(reason)) return result + '，已达到停止跟踪的条件。'
  return reason ? reason.replace(/。$/, '') + '。' : '这次评估触发了停止跟踪的条件。'
}

// Both figures must come from this assessment. A later return or a default
// setting can describe a different point in the strategy's history.
export function adjustmentExplanation(a: Adjustment) {
  const nav = a.fitness?.nav ?? a.nav
  const result = performance(nav)
  const limits = a.fitness?.absolute
  const label = evolutionActionLabel(a)
  if (a.type === 'promote') {
    const recovery = isRecovery(a)
    const line = change(limits?.promote_nav)
    const goal = recovery ? '解除警示' : '升级'
    const reached =
      line != null &&
      line >= 0 &&
      nav != null &&
      limits?.promote_nav != null &&
      nav >= limits.promote_nav
    const why =
      result && reached
        ? `评估时，模拟累计收益为 ${change(nav)}%，已达到${goal}所需的 ${line}%。`
        : `${result ? result + '，' : ''}这次评估符合${goal}条件。`
    const impact = recovery
      ? '去掉风险警示，继续按原规则跟踪，保留之前的模拟记录。'
      : (a.clears_warning ? '解除风险警示。' : '') +
        '标为「已升级」，表示模拟表现通过了这次评估。买卖规则不变，继续跟踪。'
    return { label, why, impact }
  }
  if (a.type === 'demote') {
    const line = change(limits?.demote_nav)
    const reached =
      line != null &&
      line < 0 &&
      nav != null &&
      limits?.demote_nav != null &&
      nav <= limits.demote_nav
    return {
      label,
      why:
        result && reached
          ? `评估时，${result}，已触及 ${Math.abs(line)}% 的亏损警示线。`
          : `${result ? result + '，' : ''}这次评估触发了风险警示。`,
      impact: '给这条策略加上风险警示。保留已有记录，继续模拟跟踪。',
    }
  }
  if (a.type === 'retire')
    return {
      label,
      why: retirementReason(a, result, change(limits?.retire_nav)),
      impact: '停止更新这条策略的模拟表现。之前的记录仍可查看。',
    }
  if (isChild(a)) {
    const rule = [
      ruleLabels[a.kind ?? ''],
      ...Object.entries(a.params ?? {}).map(([key, n]) => `${paramLabels[key] ?? key} ${n}`),
    ]
      .filter(Boolean)
      .join('，')
    const name = a.name ? '「' + a.name + '」' : '一条新策略'
    return {
      label,
      why: `${hasTwoParents(a) ? '把一条策略的买卖规则用在另一条策略跟踪的证券上' : '在原规则的基础上做调整'}，生成${name}。${rule ? rule + '。' : ''}`,
      impact: '新策略从待回测开始，单独计算收益。原策略的规则不变。',
    }
  }
  return { label, why: a.reason || a.name || '请查看这次评估的具体内容。', impact: '' }
}

export function adjustmentResult(a: Adjustment) {
  if (isRecovery(a)) return '继续按原规则跟踪，之前的模拟记录都保留。'
  if (a.type === 'promote') return '模拟表现通过了这次评估，原策略继续按原来的买卖规则跟踪。'
  if (a.type === 'demote') return '保留之前的模拟记录，继续跟踪这条策略。'
  if (a.type === 'retire') return '模拟表现不再更新，之前的记录仍可查看。'
  if (isChild(a)) return (a.name ? '「' + a.name + '」' : '新策略') + '需要单独回测。'
  return '这次调整已生效。'
}
