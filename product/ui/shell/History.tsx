import { useText } from '../i18n/useText.js'
import { localeRevision } from '../i18n/runtime.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  IconChevronRightOutlineRegular,
  IconClockOutlineRegular,
  IconEditOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import sidebar from './Sidebar.module.css'
import type { ChatRuntime } from '../dsh-face.js'
import { historyRows, type ChatList } from '../history.js'
import { time } from '../model.js'
import css from './History.module.css'
import type { Actions } from './types.js'
import { RenameSession } from './RenameSession.js'
import { beginHistoryTransition, captureCompanionOrigin } from './history-transition.js'
const recentPageSize = 12
// DSH stores session times in milliseconds. The shared numeric formatter takes seconds.
const updatedTime = (milliseconds: number) => time(milliseconds / 1000)

export function useChatHistory(
  list: ChatList,
  workspaces: { archivedSessionIds: readonly string[]; phase: string },
  props: Actions & Pick<ChatRuntime, 'useConnectionState'>,
) {
  const { archivedSessionIds, phase } = workspaces
  const { agentPreset } = props
  const [limit, setLimit] = useState(recentPageSize)
  const [renameId, requestRename] = useState<string>()
  const connection = props.useConnectionState((s) => s)
  const locale = localeRevision()
  const { selected, rows, recent } = useMemo(() => {
    const selected = list.ids.find((id) => (list.byId[id]?.retainedBy?.mainView ?? 0) > 0)
    const rows = historyRows(list, archivedSessionIds, selected, phase === 'ready', agentPreset)
    return { selected, rows, recent: rows.filter((row) => !row.blank) }
  }, [list, archivedSessionIds, phase, agentPreset, locale])
  const open = (id: string) => {
    if (id !== selected)
      beginHistoryTransition(
        id,
        captureCompanionOrigin(document.querySelector<HTMLElement>('[data-huohuo-conversation]')),
      )
    props.openHistory(id)
  }
  return {
    rows,
    recent: recent.slice(0, limit),
    more: recent.length > limit,
    showMore: () => setLimit((count) => count + recentPageSize),
    connection,
    reconnect: props.reconnect,
    selected,
    open,
    requestRename,
    renameDialog: renameId && (
      <RenameSession
        key={renameId}
        title={list.byId[renameId]?.title ?? ''}
        available={connection === 'connected' && recent.some((row) => row.id === renameId)}
        save={(draft) => props.renameHistory(renameId, draft)}
        close={() => requestRename(undefined)}
      />
    ),
    loading: list.phase === 'pending' || workspaces.phase === 'pending',
  }
}

type ChatHistory = ReturnType<typeof useChatHistory>
function RenameButton({
  history,
  row,
}: {
  history: ChatHistory
  row: ChatHistory['rows'][number]
}) {
  const t = useText()
  if (row.blank) return null
  return (
    <button
      type="button"
      className={css.rename}
      aria-label={t('history.renameLabel', { title: row.label })}
      aria-haspopup="dialog"
      title={t('history.rename')}
      onClick={() => history.requestRename(row.id)}
    >
      <IconEditOutlineRegular size={16} />
    </button>
  )
}

function HistoryStatus({ history, count }: { history: ChatHistory; count: number }) {
  const t = useText()
  const { connection, loading, reconnect } = history
  if (connection === 'disconnected')
    return (
      <p role="alert">
        {t('history.error')}
        <button onClick={reconnect}>{t('common.retry')}</button>
      </p>
    )
  if (loading || connection !== 'connected')
    return <ReadStatus loading hasData={count > 0} label={t('history.loading')} compact />
  return count === 0 ? <p>{t('history.empty')}</p> : null
}

export function SidebarHistory({
  history,
  collapsed,
  expanded,
  active,
  toggle,
}: {
  history: ChatHistory
  collapsed: boolean
  expanded: boolean
  active: boolean
  toggle: () => void
}) {
  const t = useText()
  const id = useId()
  return (
    <div className={sidebar.recent}>
      <button
        className={sidebar.history}
        aria-label={t('chat.recent')}
        title={collapsed ? t('chat.recent') : undefined}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={toggle}
      >
        {collapsed ? (
          <IconClockOutlineRegular size={16} />
        ) : (
          <>
            {t('chat.recent')}
            <IconChevronRightOutlineRegular size={14} />
          </>
        )}
      </button>
      <div id={id} hidden={!expanded} className={sidebar.sessions}>
        {expanded && (
          <>
            <HistoryStatus history={history} count={history.recent.length} />
            <ul aria-label={t('chat.recent')}>
              {history.recent.map((row) => (
                <li key={row.id} className={css.row}>
                  <button
                    className={sidebar.session}
                    title={`${row.label}\n${updatedTime(row.updatedAt)}`}
                    aria-current={active && history.selected === row.id ? 'page' : undefined}
                    onClick={() => history.open(row.id)}
                  >
                    <span>{row.label}</span>
                    {row.running && (
                      <span className={sidebar.dot} role="status" aria-label={t('chat.running')} />
                    )}
                  </button>
                  <RenameButton history={history} row={row} />
                </li>
              ))}
            </ul>
            {history.more && (
              <button className={sidebar.history} onClick={history.showMore}>
                {t('history.more')}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function History({ history, close }: { history: ChatHistory; close: () => void }) {
  const t = useText()
  const dialog = useRef<HTMLDialogElement>(null)
  const { rows, selected, open } = history
  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const node = dialog.current
    node?.showModal()
    return () => {
      node?.close()
      queueMicrotask(() => {
        if (trigger?.isConnected) trigger.focus()
      })
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      className={css.history}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      aria-labelledby="history-title"
    >
      <div>
        <header>
          <h2 id="history-title">{t('chat.history')}</h2>
          <button onClick={close} aria-label={t('history.close')}>
            {t('common.close')}
          </button>
        </header>
        <HistoryStatus history={history} count={rows.length} />
        {!!rows.length && (
          <ul>
            {rows.map((row) => (
              <li key={row.id} className={css.row}>
                <button
                  className={css.open}
                  aria-current={selected === row.id ? 'page' : undefined}
                  onClick={() => {
                    open(row.id)
                    close()
                  }}
                >
                  <strong>{row.label}</strong>
                  <small>
                    {row.running ? t('history.running') : ''}
                    {updatedTime(row.updatedAt)}
                  </small>
                </button>
                <RenameButton history={history} row={row} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  )
}
