import { StatusTag } from '../shared/StatusTag.js'
import { statuses } from './model.js'

export function MandateStatus({ state }: { state: string }) {
  const tone = state === 'pending_requirements' ? 'warn' : state === 'tracking' ? 'active' : 'muted'
  return <StatusTag tone={tone}>{statuses[state] || '状态待核对'}</StatusTag>
}
