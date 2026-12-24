import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { createContext, useContext, useState, type ReactNode } from 'react'
import { directoryNames, type DirectorySource } from '../../entities/directory-issues.js'
import { DetailPanel } from '../DetailPanel.js'
import { ConnectionSwitch } from './Connections.js'
import { ScopeDialog } from './ScopeDialog.js'
import { stateFor } from './coverage.js'
import { forUpstream, upstreamLabels, type Coverage } from './model.js'
import { useSourceSettings } from './useSourceSettings.js'
import css from './DataPlane.module.css'

type Props = {
  sources: DirectorySource[]
  close: () => void
  chat?: boolean
}

/** Open the existing, revision-checked controls for the affected sources.
 * The client can display settings, but cannot grant or infer access from a lookup. */
export function DirectorySettings({ sources, close, chat }: Props) {
  const { state, locked, busy, feedback, command, saved, refresh } = useSourceSettings()
  const [selected, select] = useState<Coverage>()
  const account = state?.connections.find((c) => c.connection_id === 'directory')
  const targets =
    account?.coverage.filter(
      (t) => t.capability === 'security_directory' && sources.some((s) => s === t.upstream),
    ) ?? []
  // Replace the contents instead of stacking a third modal above a picker.
  if (selected && account)
    return (
      <ScopeDialog
        account={account}
        selected={selected}
        close={() => select(undefined)}
        saved={saved}
      />
    )
  const done = () => {
    if (!busy) close()
  }
  return (
    <DetailPanel
      compact
      title="证券名录设置"
      close={done}
      footer={
        <div className={css.dialogActions}>
          <Button type="button" variant="ghost" disabled={locked} onClick={() => void refresh()}>
            刷新状态
          </Button>
          <Button type="button" variant="primary" onClick={done} disabled={busy}>
            {chat ? '返回确认' : '返回搜索'}
          </Button>
        </div>
      }
    >
      <div className={css.root}>
        <p className={css.note}>
          {chat
            ? '聊天只在本地匹配证券，不会把聊天内容发给外部联想服务。调整后返回，选择「重新匹配」。'
            : '只调整本次查询涉及的名录。返回搜索后，会重新查询刚才输入的名称或代码。'}
        </p>
        {feedback}
        {state && !account && (
          <p role="alert">当前没有可用的证券名录连接，请在「设置 → 资料源」核对。</p>
        )}
        {state && account && (
          <>
            <div className={css.row}>
              <div className={css.identity}>
                <span>{account.display_name}</span>
                <span className={css.note}>总开关，影响所有市场的证券搜索。</span>
              </div>
              <ConnectionSwitch account={account} disabled={locked} command={command} />
            </div>
            {targets.map((t) => {
              const source = state.upstreams.find((s) => s.upstream === t.upstream)
              const label = upstreamLabels[t.upstream] ?? t.upstream
              return (
                <div className={css.row} key={t.sample_id}>
                  <div className={css.identity}>
                    <span>{directoryNames[t.upstream as DirectorySource]}</span>
                    <span className={css.details}>
                      {label} · {source?.enabled === false ? '来源已屏蔽' : stateFor(account, t)}
                    </span>
                  </div>
                  <div className={css.actions}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      onClick={() => select(t)}
                    >
                      使用范围
                    </Button>
                    {source && (
                      <Switch
                        label={label}
                        checked={source.enabled}
                        disabled={locked}
                        onChange={(enabled) =>
                          void command(
                            forUpstream(source, enabled),
                            label + (enabled ? ' 已恢复' : ' 已停用'),
                          )
                        }
                      />
                    )}
                  </div>
                </div>
              )
            })}
            <p className={css.note}>
              关闭名录来源会将它加入屏蔽名单，重新打开会解除屏蔽。所有使用该来源的服务都会受影响。
            </p>
          </>
        )}
      </div>
    </DetailPanel>
  )
}

type Request = { sources: DirectorySource[]; resume: () => void }
const Setup = createContext<((request: Request) => void) | undefined>(undefined)
export const useDirectorySetup = () => useContext(Setup)

// The rights form must be a sibling of the investment/strategy form. Saving
// access must never submit an investment preview or discard a draft.
export function DirectorySetupBoundary({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request>()
  return (
    <Setup.Provider value={setRequest}>
      {children}
      {request && (
        <DirectorySettings
          sources={request.sources}
          close={() => {
            setRequest(undefined)
            requestAnimationFrame(request.resume)
          }}
        />
      )}
    </Setup.Provider>
  )
}
