import { paramLabels, type Strategy } from './model.js'
import { strategyRuleSummary } from './strategy-records.js'

export function parentIds(strategy: Strategy): string[] {
  const meta = strategy.gene?.meta
  return [
    ...new Set(
      [strategy.mutated_from, meta?.parent_a, meta?.parent_b].filter((id): id is string => !!id),
    ),
  ]
}

function familyIndex(strategies: Strategy[]) {
  const records = new Map(strategies.map((s) => [s.id, s]))
  const byParent = new Map<string, Strategy[]>()
  for (const strategy of strategies) {
    for (const id of parentIds(strategy)) {
      const children = byParent.get(id)
      if (children) children.push(strategy)
      else byParent.set(id, [strategy])
    }
  }
  return { records, byParent }
}

/** Search follows both sources of a recombination, regardless of which branch is displayed first. */
export function strategyFamilyIds(strategies: Strategy[], focus: Strategy) {
  const { records, byParent } = familyIndex(strategies)
  const members = new Set([focus.id])
  for (const id of members) {
    const strategy = records.get(id)
    if (!strategy) continue
    for (const parent of parentIds(strategy)) {
      if (records.has(parent)) members.add(parent)
    }
    for (const child of byParent.get(id) ?? []) members.add(child.id)
  }
  return members
}

/** Prefer the original lineage. A recombination has a second parent, never two copies of the child. */
export function strategyFamily(strategies: Strategy[], focus: Strategy) {
  const { records, byParent } = familyIndex(strategies)
  const lineage = new Set([focus.id])
  let root = focus,
    missingParent = false,
    incomplete = false
  while (parentIds(root).length) {
    const parent = parentIds(root)
      .map((id) => records.get(id))
      .find(Boolean)
    if (!parent) {
      missingParent = true
      break
    }
    if (lineage.has(parent.id)) {
      incomplete = true
      break
    }
    lineage.add(parent.id)
    root = parent
  }
  const children = new Map<string, Strategy[]>()
  const visited = new Set([root.id])
  const queue = [root]
  for (const parent of queue) {
    const next: Strategy[] = []
    for (const s of byParent.get(parent.id) ?? []) {
      if (visited.has(s.id)) {
        if (parentIds(s).length === 1) incomplete = true
        continue
      }
      visited.add(s.id)
      next.push(s)
      queue.push(s)
    }
    if (next.length) children.set(parent.id, next)
  }
  return {
    root,
    children,
    records,
    members: visited,
    lineage,
    missingParent,
    incomplete,
    available: parentIds(focus).length > 0 || children.has(focus.id),
  }
}

export type StrategyFamily = ReturnType<typeof strategyFamily>

export function ruleChange(parent: Strategy, child: Strategy): string {
  const n = child.params.n
  const updates: string[] = []
  if (child.plugin_ref || parent.plugin_ref || parent.kind !== child.kind) {
    updates.push(
      !child.plugin_ref && child.kind === 'breakout' && n
        ? `看收盘价有没有突破前 ${n} 天的最高价`
        : strategyRuleSummary(child),
    )
  } else {
    for (const [key, value] of Object.entries(child.params)) {
      const old = parent.params[key]
      if (old === value) continue
      if (key === 'n' && old !== undefined) {
        const label = child.kind === 'momentum' ? '对比时间' : '观察时间'
        updates.push(`把${label}从 ${old} 天改成 ${value} 天`)
      } else {
        const name = paramLabels[key] ?? key
        updates.push(old == null ? `${name}设为 ${value}` : `把${name}从 ${old} 改成 ${value}`)
      }
    }
  }
  if (
    child.symbols.length !== parent.symbols.length ||
    child.symbols.some((s) => !parent.symbols.includes(s))
  ) {
    const symbols = child.securities.map((s) => s.name).join('、')
    updates.push(symbols ? `改为跟踪${symbols}` : '调整了跟踪范围')
  }
  return (updates.join('，') || strategyRuleSummary(child)) + '。'
}
