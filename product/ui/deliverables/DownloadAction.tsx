import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PreviewContext } from '../dsh/EvidencePane.js'
import { useText } from '../i18n/useText.js'
import { FilePermissionError, readDeliveredFile } from './file.js'
import styles from './DownloadAction.module.css'

/** DSH 交付卡片动作：使用持久会话事件坐标，不从模型正文猜文件。 */
export function DownloadAction({ actionUrl }: { actionUrl: string }) {
  const t = useText()
  const preview = useContext(PreviewContext)
  const [state, setState] = useState<'idle' | 'pending' | 'success' | 'error' | 'denied'>('idle')
  const controller = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const message = feedback.current
    const action = message?.previousElementSibling?.lastElementChild
    if (!message?.textContent || !action) return
    // The fixed composer can cover the new line below a visible button. Don't
    // move the chat if the reader has scrolled away during the download.
    const frame = requestAnimationFrame(() => {
      const button = action.getBoundingClientRect()
      const center = document.elementFromPoint(
        button.left + button.width / 2,
        button.top + button.height / 2,
      )
      if (!action.contains(center)) return
      const line = message.getBoundingClientRect()
      if (!message.contains(document.elementFromPoint(line.left + line.width / 2, line.bottom - 1)))
        message.scrollIntoView({ block: 'center', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [state])
  useEffect(() => {
    setState('idle')
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [actionUrl])
  const download = async () => {
    if (controller.current) return
    const task = new AbortController()
    controller.current = task
    setState('pending')
    try {
      const { blob, filename } = await readDeliveredFile(actionUrl, task.signal)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      setState('success')
    } catch (error) {
      if (!task.signal.aborted) setState(error instanceof FilePermissionError ? 'denied' : 'error')
    } finally {
      if (controller.current === task) controller.current = null
    }
  }
  return (
    <div className={styles.root}>
      <div className={styles.actions}>
        {preview && (
          <button
            type="button"
            className={styles.preview}
            onClick={(event) => preview.openFile(actionUrl, event.currentTarget)}
          >
            {t('file.preview')}
          </button>
        )}
        <button
          type="button"
          data-huohuo-download
          disabled={state === 'pending'}
          onClick={() => void download()}
        >
          {state === 'pending'
            ? t('file.saving')
            : state === 'error' || state === 'denied'
              ? t('file.retry')
              : t('file.download')}
        </button>
      </div>
      <span ref={feedback} role="status" aria-live="polite">
        {state === 'denied'
          ? t('file.denied')
          : state === 'error'
            ? t('file.failed')
            : state === 'success'
              ? t('file.saved')
              : ''}
      </span>
    </div>
  )
}
