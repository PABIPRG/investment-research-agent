import {
  sameTarget,
  type Coverage,
  type Connection,
  type Right,
  type Rights,
  type Rule,
  type Scope,
  type Target,
} from './model.js'

type Editable = Target | 'default'
export type ScopeSelection = { target: string; batch?: string[] }

export function canRestoreSelection(
  { target, batch }: ScopeSelection,
  coverage: Pick<Coverage, 'sample_id'>[],
) {
  const available = new Set(coverage.map((row) => row.sample_id))
  return (!target || available.has(target)) && (!batch || batch.every((id) => available.has(id)))
}

export function toggleTargets(selected: string[], group: string[]) {
  const all = group.every((id) => selected.includes(id))
  return all ? selected.filter((id) => !group.includes(id)) : [...new Set([...selected, ...group])]
}

// Edit only the explicit setting. The sidecar computes effective rights, including
// market defaults, upstream-independent rules and prohibitions.
function matches(rule: Rule, target: Target) {
  return rule.upstream !== undefined && sameTarget({ ...rule, upstream: rule.upstream }, target)
}

function settings(scope: Scope, target: Editable) {
  if (target === 'default') return [scope.rights ?? {}]
  return (scope.rules ?? []).filter((r) => matches(r, target)).map((r) => r.rights)
}

export function hasSetting(scope: Scope, target: Target) {
  return settings(scope, target).some((v) => Object.keys(v).length > 0)
}

export function changedScope(before: Scope, after: Scope, target: Editable) {
  const a = settings(before, target)
  const b = settings(after, target)
  return (
    a.length !== b.length ||
    a.some(
      (row, i) =>
        Object.keys(row).length !== Object.keys(b[i]).length ||
        Object.keys(row).some((key) => row[key] !== b[i][key]),
    )
  )
}

export function commonRight(scope: Scope, targets: Editable[], key: string) {
  const values = new Set<Right | ''>()
  for (const target of targets) {
    const entries = settings(scope, target)
    if (!entries.length) values.add('')
    for (const entry of entries) values.add(entry[key] ?? '')
  }
  return values.size > 1 ? 'mixed' : (values.values().next().value ?? '')
}

// Read the sidecar's effective values separately from editable exceptions.
// Two targets can both follow their defaults and still have different rights.
export function savedRight(
  account: Pick<Connection, 'rights'>,
  targets: ('default' | Coverage)[],
  key: string,
) {
  const values = new Set(
    targets.map((t) => (t === 'default' ? account : t).rights[key] ?? 'unknown'),
  )
  return values.size > 1 ? 'mixed' : values.values().next().value
}

function withRight(rights: Rights, key: string, value: Right | ''): Rights {
  const next = { ...rights }
  if (value) next[key] = value
  else delete next[key]
  return next
}

export function changeRight(scope: Scope, targets: Editable[], key: string, value: string): Scope {
  if (
    !targets.length ||
    !(value === '' || value === 'allow' || value === 'deny' || value === 'unknown')
  )
    return scope
  if (targets.includes('default')) {
    if (targets.length !== 1 || (scope.rights?.[key] ?? '') === value) return scope
    return { ...scope, rights: withRight(scope.rights ?? {}, key, value) }
  }
  // Keep other permissions (including different values in the selection) intact.
  // Never spread a coverage sample into a rule: it contains diagnostics and an id.
  const chosen = targets.filter((t): t is Target => t !== 'default')
  const original = scope.rules ?? []
  const rules: Rule[] = []
  for (const rule of original) {
    if ((rule.rights[key] ?? '') === value || !chosen.some((t) => matches(rule, t))) {
      rules.push(rule)
    } else {
      const rights = withRight(rule.rights, key, value)
      if (Object.keys(rights).length) rules.push({ ...rule, rights })
    }
  }
  if (value) {
    for (const t of chosen) {
      if (!rules.some((r) => matches(r, t))) {
        const { market, capability, upstream } = t
        rules.push({ market, capability, upstream, rights: { [key]: value } })
      }
    }
  }
  return rules.length === original.length && rules.every((r, i) => r === original[i])
    ? scope
    : { ...scope, rules }
}
