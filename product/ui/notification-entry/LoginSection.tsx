import { useText } from '../i18n/useText.js'
import { productFetch } from '../transport.js'
import { useEffect, useRef, useState } from 'react'
import controls from '../shared/Controls.module.css'
import css from '../capabilities/Capabilities.module.css'
import local from './Login.module.css'
import { browserLoginUrl } from './target.js'
export function LoginSection() {
  const t = useText()
  const [link, setLink] = useState(''),
    [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (manual) {
      field.current?.focus()
      field.current?.select()
    }
  }, [manual])
  const [message, setMessage] = useState(''),
    [error, setError] = useState('')
  const prepare = async () => {
    setBusy(true)
    setLink('')
    setManual(false)
    setMessage('')
    setError('')
    try {
      const response = await productFetch('/api/huohuo/browser-login-url', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw Error(t('login.failed'))
      const data = await response.json(),
        url = typeof data.path === 'string' ? browserLoginUrl(data.path, location.origin) : null
      if (!url) throw Error(t('login.invalid'))
      setLink(url)
    } catch (e) {
      setError(e instanceof Error ? e.message : t('login.retry'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section
      className={`${css.root} ${controls.controls} ${local.root}`}
      aria-label={t('settings.login')}
    >
      <header className={css.header}>
        <div>
          <h2>{t('settings.login')}</h2>
        </div>
      </header>
      <h3>{t('login.other')}</h3>
      <p>{t('login.hint')}</p>
      <p className={css.caption}>{t('login.safety')}</p>
      <button disabled={busy} onClick={() => void prepare()}>
        {busy ? t('login.busy') : t('login.get')}
      </button>
      {error && <p role="alert">{error}</p>}
      {link && (
        <div className={local.link}>
          <label htmlFor="browser-login-link">{t('login.private')}</label>
          <input
            id="browser-login-link"
            ref={field}
            type={manual ? 'text' : 'password'}
            readOnly
            autoComplete="off"
            value={link}
            onFocus={(e) => e.currentTarget.select()}
          />
          <div>
            <button
              onClick={() => {
                setMessage('')
                setError('')
                void (async () => {
                  try {
                    await navigator.clipboard.writeText(link)
                    setManual(false)
                    setMessage(t('login.copied'))
                    setError('')
                  } catch {
                    setManual(true)
                    setError(t('login.copyFailed'))
                  }
                })()
              }}
            >
              {t('login.copy')}
            </button>
            <button
              onClick={() => {
                setLink('')
                setManual(false)
                setMessage('')
                setError('')
              }}
            >
              {t('login.clear')}
            </button>
          </div>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
