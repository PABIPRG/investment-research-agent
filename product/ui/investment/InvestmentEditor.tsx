import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DirectorySetupBoundary } from '../data-sources/DirectorySettings.js'
import { useEffect, useId, useRef, useState } from 'react'
import { selectableSecurities, type SearchResult } from './search-model.js'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import css from '../Form.module.css'
import { ApiError, errorText, request } from '../shared/api.js'
import { initialDraft, isLocalClear, previewCommand, type InvestmentDraft } from './editor-model.js'
import { InvestmentFields } from './InvestmentFields.js'
import { InvestmentPreview } from './InvestmentPreview.js'
import type { EditTarget, Facts, Preview } from './types.js'
export function InvestmentEditor({
  target,
  close,
  saved,
}: {
  target: EditTarget
  close: () => void
  saved: (version: number) => void
}) {
  const [draft, setDraft] = useState(() => initialDraft(target)),
    [preview, setPreview] = useState<Preview>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [dirty, setDirty] = useState(false),
    [leaving, setLeaving] = useState(false)
  const formId = useId()
  const requestId = useRef(crypto.randomUUID())
  const step = useRef<HTMLDivElement>(null),
    form = useRef<HTMLFormElement>(null),
    opened = useRef(false)
  const previewVisible = !!preview
  useEffect(() => {
    if (opened.current) return step.current?.focus()
    opened.current = true
    const first = form.current?.querySelector<HTMLElement>(
      'input:not([disabled]), textarea:not([disabled]), button:not([disabled])',
    )
    ;(first || step.current)?.focus()
  }, [previewVisible])
  const change = (patch: Partial<InvestmentDraft>) => {
    setDraft((old) => ({ ...old, ...patch }))
    setDirty(true)
    setLeaving(false)
    setPreview(undefined)
    setError('')
  }
  const requestClose = () => {
    if (busy) return
    if (dirty && !leaving) return setLeaving(true)
    close()
  }
  const remove = target.kind === 'remove'
  const showPreview = async () => {
    setBusy(true)
    setError('')
    try {
      let current = draft
      if (
        target.position?.exchange === 'BSE' &&
        draft.security &&
        !isLocalClear(target, draft.quantity) &&
        (target.kind === 'holding' || target.kind === 'trade')
      ) {
        const selected = draft.security
        const result = await request<SearchResult>('security-search', {
          query: selected.code + '.BJ',
        })
        const fresh = selectableSecurities(result).find(
          (row) =>
            row.entity_id === selected.entity_id && row.instrument_key === selected.instrument_key,
        )
        if (!fresh) throw Error('北交所名录暂时无法核对这笔持仓。请稍后再预览。')
        // Keep the original position reference if the user returns to the form and clears it.
        current = { ...draft, security: fresh }
      }
      const command = previewCommand(target, current, requestId.current)
      setPreview(await request<Preview>('investment-command', { action: 'preview', ...command }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const commit = async () => {
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      const result = await request<{ facts: Facts }>('investment-command', {
        action: 'commit',
        preview_id: preview.preview_id,
        request_key: preview.preview_id,
      })
      window.dispatchEvent(new Event('huohuo-investment-changed'))
      saved(result.facts.version)
    } catch (e) {
      setError(errorText(e))
      if (e instanceof ApiError && e.status === 409) setPreview(undefined)
    } finally {
      setBusy(false)
    }
  }
  const title =
    target.kind === 'holding'
      ? target.position
        ? '校正持仓'
        : '添加持仓'
      : {
          watchlist: '添加自选',
          trade: '记录已发生成交',
          revision: '更正成交',
          remove: '移除自选',
        }[target.kind]
  return (
    <DetailPanel
      title={title}
      close={requestClose}
      footer={
        <div className={css.editorFooter}>
          {preview ? (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>
                返回修改
              </Button>
              {remove ? (
                <button data-variant="danger" disabled={busy} onClick={() => void commit()}>
                  {busy ? '正在保存…' : '确认移除'}
                </button>
              ) : (
                <Button variant="primary" disabled={busy} onClick={() => void commit()}>
                  {busy ? '正在保存…' : preview.impact.local_clear_notice ? '确认清零' : '确认保存'}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="ghost" type="button" disabled={busy} onClick={requestClose}>
                取消
              </Button>
              <Button
                type="submit"
                form={formId}
                variant="primary"
                disabled={busy || !draft.security}
              >
                {busy ? '正在核对…' : '下一步：核对影响'}
              </Button>
            </>
          )}
        </div>
      }
    >
      {leaving && (
        <div role="alert" className={css.discard}>
          <p>已填写的内容尚未保存，关闭后会丢失。</p>
          <div>
            <Button variant="outline" onClick={() => setLeaving(false)} autoFocus>
              继续填写
            </Button>
            <button data-variant="danger" onClick={close}>
              放弃并关闭
            </button>
          </div>
        </div>
      )}
      <div ref={step} tabIndex={-1} className={css.steps} aria-label="记录步骤">
        {preview ? (
          <>
            <span>1 填写记录</span>
            <strong>2 核对并保存</strong>
          </>
        ) : (
          <>
            <strong>1 填写记录</strong>
            <span>2 核对并保存</span>
          </>
        )}
      </div>
      {error && (
        <p ref={revealDialogAlert} role="alert" className={css.error}>
          {error}
        </p>
      )}
      {preview ? (
        <InvestmentPreview preview={preview} target={target} draft={draft} />
      ) : (
        <DirectorySetupBoundary>
          <form
            id={formId}
            ref={form}
            className={css.form}
            onSubmit={(e) => {
              e.preventDefault()
              void showPreview()
            }}
          >
            <fieldset disabled={busy}>
              {remove ? (
                <p>
                  移除 <strong>{draft.security?.name}</strong>（{target.watch?.ticker}
                  ）的自选记录？
                </p>
              ) : (
                <InvestmentFields target={target} draft={draft} change={change} disabled={busy} />
              )}
            </fieldset>
          </form>
        </DirectorySetupBoundary>
      )}
    </DetailPanel>
  )
}
