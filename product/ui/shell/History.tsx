import { useText } from '../i18n/useText.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { useEffect, useRef } from 'react'
import type { ChatRuntime } from '../dsh-face.js'
import { historyRows } from '../history.js'
import { time } from '../model.js'
import css from './History.module.css'
import type { Actions } from './types.js'
import { beginHistoryTransition, captureCompanionOrigin } from './history-transition.js'
export function History(props: ChatRuntime & Actions & { close: () => void }) {
  const t = useText()
  const dialog = useRef<HTMLDialogElement>(null),
    list = props.useSessions((s) => s),
    workspaces = props.useWorkspaces((s) => s),
    connection = props.useConnectionState((s) => s)
  const selected = list.ids.find((id) => (list.byId[id]?.retainedBy?.mainView ?? 0) > 0)
  const rows = historyRows(
    list,
    workspaces.archivedSessionIds,
    selected,
    workspaces.phase === 'ready',
    props.agentPreset,
  )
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
      onCancel={props.close}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.close()
      }}
      aria-labelledby="history-title"
    >
      <div>
        <header>
          <h2 id="history-title">{t('chat.history')}</h2>
          <button onClick={props.close} aria-label={t('history.close')}>
            {t('common.close')}
          </button>
        </header>
        {connection !== 'connected' ? (
          <p role="alert">
            {t('history.error')}
            <button onClick={props.reconnect}>{t('common.retry')}</button>
          </p>
        ) : null}
        <ReadStatus
          loading={list.phase === 'pending' || workspaces.phase === 'pending'}
          hasData={rows.length > 0}
          label={t('history.loading')}
          compact
        />
        {list.phase === 'ready' &&
          workspaces.phase === 'ready' &&
          connection === 'connected' &&
          !rows.length && <p>{t('history.empty')}</p>}
        {!!rows.length && (
          <ul>
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  aria-current={selected === row.id ? 'page' : undefined}
                  onClick={() => {
                    if (row.id !== selected)
                      beginHistoryTransition(
                        row.id,
                        captureCompanionOrigin(
                          dialog.current?.closest<HTMLElement>('[data-huohuo-conversation]') ??
                            null,
                        ),
                      )
                    props.openHistory(row.id)
                    props.close()
                  }}
                >
                  <strong>{row.label}</strong>
                  <small>
                    {row.running ? t('history.running') : ''}
                    {time(new Date(row.updatedAt).toISOString())}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  )
}
