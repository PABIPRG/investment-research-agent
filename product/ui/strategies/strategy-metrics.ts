type Metric = number | null | undefined

// Sign and colour must agree with the two decimals the reader sees.
function displayed(value: Metric) {
  if (value == null || !Number.isFinite(value)) return null
  return Math.abs(value) < 0.005 ? 0 : value
}

export function returnDirection(value: Metric) {
  const n = displayed(value)
  if (n === null || n === 0) return
  return n > 0 ? 'rise' : 'fall'
}

export function pct(value: Metric, signed = false) {
  const n = displayed(value)
  if (n === null) return '—'
  const prefix = signed && n > 0 ? '+' : ''
  return `${prefix}${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}
