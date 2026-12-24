import { useState } from 'react'
import { request } from '../shared/api.js'
import type { AccountView } from './account-model.js'
import css from '../Investment.module.css'

export function SaveValuation({
  account,
  refresh,
  busy,
}: {
  account?: AccountView
  refresh: () => void
  busy: boolean
}) {
  const [id] = useState(() => crypto.randomUUID())
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const ticket = account?.save_ticket
  const save = async () => {
    if (!ticket || busy || saving || saved) return
    setSaving(true)
    setError('')
    try {
      await request('investment-command', { action: 'save-valuation', request_id: id, ticket })
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存结果待核对，请用同一估值重试')
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className={css.valuationActions}>
      <button disabled={busy || saving} onClick={refresh}>
        刷新估值
      </button>
      {ticket && !saved && (
        <button disabled={busy || saving} onClick={() => void save()}>
          {saving ? '保存中…' : '保存本次估值'}
        </button>
      )}
      {saved && <span role="status">本次估值已保存</span>}
      {account && !ticket && <span>即时估值。行情完整且允许保存依据和计算结果时可保存。</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
