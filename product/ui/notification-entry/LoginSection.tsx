import { productFetch } from '../transport.js'
import { useEffect, useRef, useState } from 'react'
import controls from '../shared/Controls.module.css'
import css from '../capabilities/Capabilities.module.css'
import local from './Login.module.css'
import { browserLoginUrl } from './target.js'
export function LoginSection() {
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
      if (!response.ok) throw Error('暂时无法获取登录链接，请确认本页仍已登录后重试。')
      const data = await response.json(),
        url = typeof data.path === 'string' ? browserLoginUrl(data.path, location.origin) : null
      if (!url) throw Error('登录链接无法核验，请重新获取。')
      setLink(url)
    } catch (e) {
      setError(e instanceof Error ? e.message : '获取失败，请重试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={`${css.root} ${controls.controls} ${local.root}`} aria-label="访问与登录">
      <header className={css.header}>
        <div>
          <h2>访问与登录</h2>
          <p>在自己的其他浏览器登录火火。</p>
        </div>
      </header>
      <h3>在其他浏览器登录</h3>
      <p>
        获取登录链接，复制到自己的另一个浏览器打开。登录后，重新打开通知里的提醒链接，即可回到对应记录。
      </p>
      <p className={css.caption}>
        持有此链接的人可以访问本实例，请只在自己的浏览器使用。服务重启后需要重新获取。
      </p>
      <button disabled={busy} onClick={() => void prepare()}>
        {busy ? '正在获取…' : '获取登录链接'}
      </button>
      {error && <p role="alert">{error}</p>}
      {link && (
        <div className={local.link}>
          <label htmlFor="browser-login-link">仅供本人使用的登录链接</label>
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
                    setMessage('登录链接已复制，请在自己的另一个浏览器中打开。')
                    setError('')
                  } catch {
                    setManual(true)
                    setError('浏览器未允许自动复制，请选中上方链接，使用系统的复制菜单。')
                  }
                })()
              }}
            >
              复制登录链接
            </button>
            <button
              onClick={() => {
                setLink('')
                setManual(false)
                setMessage('')
                setError('')
              }}
            >
              清除链接
            </button>
          </div>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
