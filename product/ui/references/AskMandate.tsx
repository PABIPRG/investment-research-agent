import { useState } from 'react'
import { askMandate } from './context.js'
export function AskMandate({
  mandate,
  execution,
  disabled = false,
  label = '问火火怎么办',
  tone = 'primary',
  onOpened,
}: {
  mandate: string
  execution?: string
  disabled?: boolean
  tone?: 'primary' | 'secondary'
  label?: string
  onOpened?: () => void
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  return (
    <span data-ask-mandate>
      <button
        disabled={disabled || busy}
        aria-busy={busy}
        data-variant={tone === 'primary' ? 'primary' : undefined}
        onClick={() => {
          setBusy(true)
          setError('')
          void askMandate(mandate, execution)
            .then(() => onOpened?.())
            .catch(() => setError('暂时无法读取这项委托，草稿未改动。请查看记录或稍后重试。'))
            .finally(() => setBusy(false))
        }}
      >
        {label}
      </button>
      {error && <small role="alert">{error}</small>}
    </span>
  )
}
