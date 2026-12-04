import { useText } from '../i18n/useText.js'
import css from './EyeToggle.module.css'
import { useHideAmount } from './useHideAmount.js'

/** Shared eye icon toggle synced with global amount-privacy state. */
export function EyeToggle({ className }: { className?: string }) {
  const t = useText()
  const [hidden, setHidden] = useHideAmount()
  const label = hidden ? t('account.showAmounts') : t('account.hideAmounts')
  return (
    <button
      type="button"
      className={`${css.eyeBtn}${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-pressed={hidden}
      title={label}
      onClick={() => setHidden(!hidden)}
    >
      {hidden ? (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.2 8c1.3-2.3 3.4-3.5 5.8-3.5 2.4 0 4.5 1.2 5.8 3.5-1.3 2.3-3.4 3.5-5.8 3.5-2.4 0-4.5-1.2-5.8-3.5Z"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <path
            d="M2.5 13.5 13.5 2.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.2 8c1.3-2.3 3.4-3.5 5.8-3.5 2.4 0 4.5 1.2 5.8 3.5-1.3 2.3-3.4 3.5-5.8 3.5-2.4 0-4.5-1.2-5.8-3.5Z"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <circle cx="8" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.35" />
        </svg>
      )}
    </button>
  )
}
