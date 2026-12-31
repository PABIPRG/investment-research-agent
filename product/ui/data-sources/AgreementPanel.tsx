import { AgreementActions } from './AgreementActions.js'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import { DataPlaneError, type Connection } from './model.js'
import {
  removal,
  type Binding,
  type Impact,
  type Inventory,
  type PlanID,
  type Preview,
  type Receipt,
  type Target,
} from '../../source-agreements.js'
import {
  request,
  sourcePreview,
  receiptNotice,
  type ChatGrant,
  retain,
  changes,
  remember,
  pending,
  type Selections,
  verifyReceipt,
  readReceipt,
  submitAgreement,
} from './agreement-model.js'
import { BindingEditor, AgreementList } from './SourceBinding.js'
import { RemovalChoices } from './RemovalChoices.js'
import { Review, Result } from './AgreementReview.js'
import { usePreserveChoices } from './useSettingsResize.js'
import css from './Agreements.module.css'

type Props = {
  account?: Connection
  restored?: Selections
  target?: string
  kind?: 'strategy'
  recommend?: string[]
  configure?: () => void
  chat?: ChatGrant
  close: () => void
  saved: (message: string) => void | Promise<void>
}
const message = (err: unknown) =>
  err instanceof DataPlaneError ? err.message : '暂时无法读取结果，请检查连接后重试查询。'

export function AgreementPanel(props: Props) {
  const { account, target, kind, recommend, configure, chat, close, saved, restored } = props
  const [list, setList] = useState<Target[]>()
  const [edit, setEdit] = useState<Target>()
  const [draft, setDraft] = useState<Binding[]>()
  const [impact, setImpact] = useState<Impact>()
  const [diff, setDiff] = useState('')
  const previous = useRef<Impact>()
  const [choices, update] = useState<Selections>(restored ?? {})
  const [deleteDefinition, setDelete] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const [receipt, setReceipt] = useState<Receipt>()
  const [unknown, setUnknown] = useState<PlanID | undefined>(() => pending())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const top = useRef<HTMLDivElement>(null)
  const guard = useRef(false)
  usePreserveChoices(!busy && !receipt && !unknown ? impact?.connection_id : undefined, choices)
  const done = async (r: Receipt, id: PlanID) => {
    verifyReceipt(r, id)
    remember()
    setUnknown(undefined)
    setReceipt(r)
    setPreview(undefined)
    try {
      await saved(receiptNotice(r))
    } catch {
      setError('操作已完成，列表刷新失败。可以稍后再刷新。')
    }
  }
  const perform = async (work: () => Promise<void>) => {
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (err) {
      setError(message(err))
      if (err instanceof DataPlaneError && err.status === 409) {
        setPreview(undefined)
        setRevision((x) => x + 1)
      }
    } finally {
      guard.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    let current = true
    if (unknown || receipt) return
    setBusy(true)
    setPreview(undefined)
    setEdit(undefined)
    setDraft(undefined)
    setList(undefined)
    setImpact(undefined)
    setDelete(false)
    const read = async () => {
      if (chat || recommend) {
        const data = await sourcePreview(chat, recommend)
        if (current) setPreview(data)
      } else if (account) {
        const data = await request<Impact>('impact', { connection_id: account.connection_id })
        if (!current) return
        const kept = retain(data, choices)
        setDiff(changes(previous.current, data, choices, kept, !!restored))
        previous.current = data
        update(kept)
        setImpact(data)
      } else {
        const data = await request<Inventory>('inventory')
        const rows = data.targets.filter(
          (t) => (!kind || t.kind === kind) && (!target || t.key === target),
        )
        if (!current) return
        setList(rows)
        if (target && rows[0]) setEdit(rows[0])
      }
    }
    void read()
      .catch((err) => {
        if (current) setError(message(err))
      })
      .finally(() => {
        if (current) setBusy(false)
      })
    return () => {
      current = false
    }
  }, [account, chat, target, kind, recommend, revision, !!unknown, !!receipt])
  useEffect(() => {
    top.current?.scrollIntoView({ block: 'start' })
  }, [edit, preview, receipt, error, revision, unknown])
  const query = async (id: PlanID) => {
    const result = await readReceipt(id)
    if (result.status === 'committed') return done(result, id)
    setError('还没有查到提交回执。请再查一次，或核对当前状态。')
  }
  const commit = () =>
    perform(async () => {
      if (!preview) return
      const { confirmation } = preview
      const result = await submitAgreement(confirmation)
      if (result) return done(result, confirmation)
      setUnknown(confirmation)
      await query(confirmation)
    })
  const review = (body: Record<string, unknown>) =>
    perform(async () => setPreview(await request<Preview>('preview', body)))
  const remaining = impact?.items.filter((i) => !choices[i.key]) ?? []
  const locate = () => {
    const input = top.current?.parentElement?.querySelector<HTMLButtonElement>(
      'li[data-pending] button[role="combobox"]',
    )
    input?.focus()
    input?.scrollIntoView({ block: 'center' })
  }
  const refresh = () => {
    setError('')
    setRevision((x) => x + 1)
  }
  const quit = () => {
    if (!busy) close()
  }
  const title = account
    ? '移除连接 · ' + account.display_name
    : chat
      ? '核对对话权限 · ' + chat.account.display_name
      : recommend
        ? '核对策略资料源'
        : '委托与策略的资料源'
  const frame = (body: ReactNode, footer: ReactNode) => (
    <DetailPanel title={title} close={quit} stableHeight="tall" deferReminders footer={footer}>
      {kind === 'strategy' && !receipt && (
        <p>
          {recommend ? '本次核对 ' + recommend.length + ' 条策略的行情来源。' : ''}
          来源用于回测与后台模拟。更换来源会保留历史回测和原模拟分段，新来源需要重新核验。仅确认下方列出的范围。
        </p>
      )}
      <div className={css.stack} ref={top}>
        {error && (
          <p role="alert" className={css.warning}>
            {error}
          </p>
        )}
        {busy && !preview && <span role="status">正在核对…</span>}
        {body}
      </div>
    </DetailPanel>
  )
  if (edit && !impact && !receipt && !unknown && !preview)
    return (
      <BindingEditor
        target={edit}
        configure={configure}
        direct={!!target}
        current={draft}
        busy={busy}
        cancel={() => (target ? quit() : setEdit(undefined))}
        save={(bindings) => {
          setDraft(bindings)
          void review({ operation: 'bind', target: edit.key, version: edit.version, bindings })
        }}
        frame={frame}
      />
    )
  const footer = (
    <AgreementActions
      busy={busy}
      quit={quit}
      stage={
        receipt
          ? { kind: 'complete' }
          : unknown
            ? {
                kind: 'unknown',
                lookup: () => void perform(() => query(unknown)),
                check: () => {
                  remember()
                  setUnknown(undefined)
                  refresh()
                },
              }
            : preview
              ? {
                  kind: 'preview',
                  plan: preview.plan,
                  back: () => setPreview(undefined),
                  commit,
                }
              : impact
                ? {
                    kind: 'removing',
                    remaining: remaining.length,
                    selected: Object.keys(choices).length,
                    locate,
                    refresh,
                    review: () =>
                      void review(removal(impact, Object.values(choices), deleteDefinition)),
                  }
                : { kind: 'inventory', refresh }
      }
    />
  )
  const body = (
    <>
      {receipt ? (
        <Result receipt={receipt} />
      ) : unknown ? (
        <p>
          上次提交结果还未核实。请按原操作编号查询，不要重新提交。
          <br />
          {unknown.operation_id}
        </p>
      ) : preview ? (
        <Review preview={preview} />
      ) : (
        <fieldset className={css.contents} disabled={busy}>
          {impact ? (
            <>
              {diff && (
                <p role="status" className={css.caution}>
                  {diff}
                </p>
              )}
              <RemovalChoices
                {...{ impact, choices, update, deleteDefinition }}
                setDeleteDefinition={setDelete}
              />
            </>
          ) : (
            list && (
              <AgreementList
                list={list}
                choose={(item) => {
                  setDraft(undefined)
                  setEdit(item)
                }}
              />
            )
          )}
        </fieldset>
      )}
    </>
  )
  return frame(body, footer)
}
