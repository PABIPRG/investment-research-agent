/** 聊天确认和页面编辑使用同一组点位比较，最终以业务侧校验及回执为准。 */
export const pointDirections: Record<string, string> = {
  '>=': '不低于',
  '>': '高于',
  '<=': '不高于',
  '<': '低于',
}

export function isIndexScope(scope?: { entity_id?: string }) {
  return scope?.entity_id?.startsWith('INDEX:') === true
}

export function pointRuleReady(rule?: {
  mode: string
  condition?: { type: string; metric?: string; operator?: string; threshold?: unknown }
  notify_on?: string
  cooldown_minutes?: unknown
}) {
  const c = rule?.condition
  const minutes = rule?.cooldown_minutes ?? 60
  return (
    rule?.mode === 'condition' &&
    (rule.notify_on ?? 'transition') === 'transition' &&
    c?.type === 'numeric' &&
    c.metric === 'price' &&
    Object.hasOwn(pointDirections, c.operator ?? '') &&
    typeof c.threshold === 'number' &&
    Number.isFinite(c.threshold) &&
    c.threshold > 0 &&
    typeof minutes === 'number' &&
    Number.isInteger(minutes) &&
    minutes >= 0 &&
    minutes <= 43200
  )
}
