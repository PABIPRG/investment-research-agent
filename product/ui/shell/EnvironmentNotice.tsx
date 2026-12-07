import { useText } from '../i18n/useText.js'
import { productFetch } from '../transport.js'
import { useEffect, useState } from 'react'
import css from './Root.module.css'

const cacheKey = 'huohuo.env-controlled'
let cachedControlled: boolean | undefined

function readCached(): boolean {
  if (cachedControlled !== undefined) return cachedControlled
  try {
    const saved = sessionStorage.getItem(cacheKey)
    if (saved === '1' || saved === '0') {
      cachedControlled = saved === '1'
      return cachedControlled
    }
  } catch {}
  return false
}

/** compact 用于侧边栏内的窄条（隐藏长说明）；className 覆盖默认的整宽样式。 */
export function EnvironmentNotice({
  className,
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const t = useText()
  const [controlled, setControlled] = useState(readCached)
  useEffect(() => {
    const abort = new AbortController()
    productFetch('api/huohuo/environment', { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data === null) return
        const next = data?.controlled === true
        cachedControlled = next
        try {
          sessionStorage.setItem(cacheKey, next ? '1' : '0')
        } catch {}
        setControlled(next)
      })
      .catch(() => {})
    return () => abort.abort()
  }, [])
  return controlled ? (
    <aside className={className ?? css.environment} aria-label={t('preview.label')}>
      <strong>{t('preview.title')}</strong>
      {!compact && <p>{t('preview.detail')}</p>}
    </aside>
  ) : null
}
