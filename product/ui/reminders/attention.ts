import { useSnapshot } from '../shared/useSnapshot.js'
import { request } from '../shared/api.js'
import { refreshReminders } from './store.js'
import { useEffect } from 'react'
export type AttentionItem = {
  id: string
  title: string
  body: string
  status: string
  mandate_id?: string
  execution_id?: string
  session_id?: string
  snooze_until?: number
  source_available?: boolean
  deliveries?: { channel: string; status: string }[]
}
let revision = 0
export function useAttention() {
  const snapshot = useSnapshot<{ items: AttentionItem[]; complete: boolean }>(
    `attention:${revision}`,
    (signal) => request('notification-attention', undefined, signal),
    { pollMs: () => 3000 },
  )
  useEffect(() => {
    const refresh = () => snapshot.revalidate()
    window.addEventListener('huohuo-attention-changed', refresh)
    return () => window.removeEventListener('huohuo-attention-changed', refresh)
  }, [snapshot.revalidate])
  return snapshot
}
export async function respondAttention(id: string, action: 'view' | 'snooze' | 'ignore') {
  const command = 'huohuo.attention-command:' + id + ':' + action
  let requestKey: string = crypto.randomUUID()
  try {
    requestKey = sessionStorage.getItem(command) || requestKey
    sessionStorage.setItem(command, requestKey)
  } catch {}
  const result = await request<AttentionItem>('notification-attention-command', {
    id,
    action,
    request_key: requestKey,
  })
  try {
    sessionStorage.removeItem(command)
  } catch {}
  revision++
  window.dispatchEvent(new Event('huohuo-attention-changed'))
  void refreshReminders()
  return result
}
export function attentionTarget(item: AttentionItem) {
  const params = new URLSearchParams({
    'huohuo-view': item.session_id ? 'chat' : 'mandates',
    attention: item.id,
  })
  if (item.mandate_id) params.set('mandate', item.mandate_id)
  if (item.execution_id) params.set('execution', item.execution_id)
  if (item.session_id) params.set('session', item.session_id)
  return '/#' + params
}
