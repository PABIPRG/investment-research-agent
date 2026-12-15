import { pct, returnDirection } from './strategy-metrics.js'
import local from './Strategy.module.css'

export function returnClass(value: number | null | undefined) {
  const direction = returnDirection(value)
  return direction && local[direction]
}

export function ReturnValue({ value }: { value?: number | null }) {
  return <span className={returnClass(value)}>{pct(value, true)}</span>
}
