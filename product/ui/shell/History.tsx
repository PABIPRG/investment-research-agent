import { ReadStatus } from '../shared/ReadStatus.js'
import { useEffect, useRef } from 'react'
import type { ChatRuntime } from '../dsh-face.js'
import { historyRows } from '../history.js'
import { time } from '../model.js'
import css from './History.module.css'
import type { Actions } from './types.js'
import { beginHistoryTransition, captureCompanionOrigin } from './history-transition.js'
export function History(props: ChatRuntime & Actions & { close: () => void }) {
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
          <h2 id="history-title">历史对话</h2>
          <button onClick={props.close} aria-label="关闭历史对话">
            关闭
          </button>
        </header>
        {connection !== 'connected' ? (
          <p role="alert">
            暂时连不上历史对话，请再试一次。
            <button onClick={props.reconnect}>再试一次</button>
          </p>
        ) : null}
        <ReadStatus
          loading={list.phase === 'pending' || workspaces.phase === 'pending'}
          hasData={rows.length > 0}
          label="正在加载历史对话…"
          compact
        />
        {list.phase === 'ready' &&
          workspaces.phase === 'ready' &&
          connection === 'connected' &&
          !rows.length && <p>暂无历史对话。</p>}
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
                    {row.running ? '进行中 · ' : ''}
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
