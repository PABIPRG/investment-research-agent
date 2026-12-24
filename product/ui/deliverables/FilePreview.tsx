import { useEffect, useRef, useState } from 'react'
import { useText } from '../i18n/useText.js'
import { previewKind, readDeliveredFile } from './file.js'
import css from './FilePreview.module.css'

type Preview = { kind: 'html' | 'svg'; filename: string; url: string }

export function FilePreview({ actionUrl }: { actionUrl: string }) {
  const t = useText()
  const [file, setFile] = useState<Preview>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const task = new AbortController()
    let url: string | undefined
    readDeliveredFile(actionUrl, task.signal)
      .then((result) => {
        task.signal.throwIfAborted()
        const kind = previewKind(result)
        if (!kind) throw Error('unsupported preview')
        url = URL.createObjectURL(result.blob)
        setFile({ kind, filename: result.filename, url })
      })
      .catch(() => {
        if (!task.signal.aborted) setFailed(true)
      })
    return () => {
      task.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [actionUrl, attempt])
  if (failed)
    return (
      <p role="alert">
        {t('file.error')}
        <button
          type="button"
          onClick={() => {
            setFile(undefined)
            setFailed(false)
            retry((n) => n + 1)
          }}
        >
          {t('common.retry')}
        </button>
      </p>
    )
  if (!file) return <p role="status">{t('file.loading')}</p>
  return (
    <>
      <div className={css.filename} title={file.filename}>
        {file.filename}
      </div>
      {file.kind === 'html' ? (
        <iframe
          title={file.filename}
          src={file.url}
          sandbox=""
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <VectorImage file={file} fail={() => setFailed(true)} />
      )}
    </>
  )
}

function VectorImage({ file, fail }: { file: Preview; fail: () => void }) {
  const t = useText()
  const viewer = useRef<HTMLDivElement>(null)
  const [natural, setNatural] = useState(0)
  const [fit, setFit] = useState(0)
  const [width, setWidth] = useState<number>()
  useEffect(() => {
    const node = viewer.current
    if (!node) return
    const observer = new ResizeObserver(() => setFit(node.clientWidth))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const current = width ?? fit
  const min = Math.min(fit, natural)
  const max = Math.max(natural * 2, fit)
  return (
    <>
      <div className={css.tools}>
        <button
          type="button"
          aria-label={t('file.zoomOut')}
          title={t('file.zoomOut')}
          disabled={!natural || current <= min}
          onClick={() => setWidth(Math.max(min, Math.round(current / 1.5)))}
        >
          −
        </button>
        <button
          type="button"
          aria-label={t('file.original')}
          title={t('file.original')}
          disabled={!natural}
          onClick={() => setWidth(natural)}
        >
          {natural && current ? Math.round((current / natural) * 100) + '%' : '…'}
        </button>
        <button
          type="button"
          aria-label={t('file.zoomIn')}
          title={t('file.zoomIn')}
          disabled={!natural || current >= max}
          onClick={() => setWidth(Math.min(max, Math.round(current * 1.5)))}
        >
          +
        </button>
        <button
          type="button"
          aria-pressed={width === undefined}
          onClick={() => setWidth(undefined)}
        >
          {t('file.fit')}
        </button>
      </div>
      <div
        ref={viewer}
        className={css.viewer}
        tabIndex={0}
        role="region"
        aria-label={file.filename}
      >
        <img
          alt={file.filename}
          src={file.url}
          style={{ width: width ?? '100%' }}
          onLoad={(e) => setNatural(e.currentTarget.naturalWidth)}
          onError={fail}
        />
      </div>
    </>
  )
}
