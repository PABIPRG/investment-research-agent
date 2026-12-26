import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { Connections } from './Connections.js'
import { ScopeDialog } from './ScopeDialog.js'
import { canRestoreSelection } from './scope-editor.js'
import { useState } from 'react'
import { useSourceSettings } from './useSourceSettings.js'
import controls from '../shared/Controls.module.css'
import type { Connection, Coverage } from './model.js'
import { CustomProviderDialog } from './CustomProviderDialog.js'
import { ProviderConfigDialog } from './ProviderConfigDialog.js'
import { AccountDialog, VerifyDialog } from './ConnectionDialogs.js'
import { AgreementPanel } from './AgreementPanel.js'
import { ConnectionUsage } from './ConnectionUsage.js'
import { pending, type Selections } from './agreement-model.js'
import { useResizedDialog, type ScopeDraft } from './useSettingsResize.js'
import { SourceBlocks } from './SourceBlocks.js'
import { SourceCoverage } from './SourceCoverage.js'
import css from './DataPlane.module.css'

type Dialog =
  | { kind: 'custom' | 'add' | 'agreements'; account?: undefined; target?: string }
  | {
      kind: 'edit' | 'remove' | 'credentials' | 'verify' | 'scope' | 'usage'
      account: Connection
      restored?: Selections
      draft?: ScopeDraft
      selected?: Coverage
    }

export function DataPlanePanel({ coverage }: { coverage: boolean }) {
  const [dialog, setDialog] = useState<Dialog>()
  const [chatGrant, setChatGrant] = useState<{ account: Connection; coverage: Coverage }>()
  const resized = useResizedDialog()
  const { state, locked, feedback, execute, command, saved, refresh } = useSourceSettings(
    (data) => {
      if (resized.current) {
        const form = resized.current
        resized.current = undefined
        const account = data.connections.find((c) => c.connection_id === form.id)
        if (!account || pending()) return
        if ('choices' in form) {
          if (account.removable) setDialog({ kind: 'remove', account, restored: form.choices })
        } else if (
          account.revision === form.revision &&
          account.scope_revision === form.scopeRevision &&
          canRestoreSelection(form.draft, account.coverage)
        ) {
          setDialog({ kind: 'scope', account, draft: form.draft })
        }
      }
    },
  )
  const open = (
    kind: 'scope' | 'verify' | 'credentials',
    account: Connection,
    selected?: Coverage,
  ) => setDialog({ kind, account, selected })
  const close = () => setDialog(undefined)
  const cache = state?.cache_stats
  return (
    <section className={css.root + ' ' + controls.controls} aria-label="行情与基础数据源">
      <header className={css.header}>
        <h3>{coverage ? '数据覆盖情况' : '数据服务'}</h3>
        <div className={css.actions}>
          <Button variant="ghost" size="sm" disabled={locked} onClick={() => void refresh()}>
            刷新数据源
          </Button>
          {!coverage && (
            <Button
              variant="primary"
              size="sm"
              disabled={locked || !state}
              onClick={() => setDialog({ kind: 'add' })}
            >
              添加数据源
            </Button>
          )}
        </div>
      </header>
      {feedback}
      {state && (
        <>
          {coverage ? (
            <SourceCoverage
              state={state}
              command={command}
              busy={locked}
              open={open}
              grantChat={(account, coverage) => setChatGrant({ account, coverage })}
            />
          ) : (
            <>
              <Connections
                state={state}
                disabled={locked}
                command={command}
                open={(kind, account) => setDialog({ kind, account })}
                custom={() => setDialog({ kind: 'custom' })}
              />
              <SourceBlocks state={state} execute={execute} busy={locked} />
              <div className={css.row}>
                <div className={css.identity}>
                  <span>委托与策略的资料源</span>
                  {state.pending.mandates > 0 && (
                    <span className={css.warn}>
                      {state.pending.mandates}{' '}
                      个委托等待重新绑定资料源。核对前暂停取数，到期提醒不受影响。
                    </span>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  aria-label={pending() ? '查询上次处理结果' : '委托与策略的资料源'}
                  onClick={() => setDialog({ kind: 'agreements' })}
                >
                  {pending() ? '查询上次处理结果' : '管理约定'}
                </Button>
              </div>
              {cache && cache.total_bars > 0 && (
                <p className={css.cacheSummary}>
                  旧版日线缓存共 {cache.total_bars} 条，新的研究不会读取这些记录。
                </p>
              )}
            </>
          )}
          {(dialog?.kind === 'add' || dialog?.kind === 'edit') && (
            <AccountDialog
              accounts={state.connections}
              current={dialog.account}
              refresh={refresh}
              {...{ close, saved }}
            />
          )}
          {dialog?.kind === 'scope' && <ScopeDialog inSettings {...dialog} {...{ close, saved }} />}
          {chatGrant && (
            <AgreementPanel chat={chatGrant} close={() => setChatGrant(undefined)} saved={saved} />
          )}
          {dialog?.kind === 'verify' && <VerifyDialog {...dialog} {...{ close, saved }} />}
          {dialog?.kind === 'usage' && (
            <ConnectionUsage
              account={dialog.account}
              close={close}
              choose={(target) => setDialog({ kind: 'agreements', target })}
              remove={() => setDialog({ kind: 'remove', account: dialog.account })}
            />
          )}
          {(dialog?.kind === 'remove' || dialog?.kind === 'agreements') && (
            <AgreementPanel
              target={dialog.kind === 'agreements' ? dialog.target : undefined}
              account={dialog.account}
              restored={dialog.kind === 'remove' ? dialog.restored : undefined}
              {...{ close, saved }}
            />
          )}
          {dialog?.kind === 'custom' && (
            <CustomProviderDialog
              onClose={close}
              onCreated={async (name, auth) =>
                saved('已添加 ' + name + (auth ? '，请配置凭据后再启用。' : '。'))
              }
            />
          )}
          {dialog?.kind === 'credentials' && (
            <ProviderConfigDialog
              provider={dialog.account}
              onClose={close}
              onSaved={() => saved('凭据设置已更新，请核对使用范围。')}
            />
          )}
        </>
      )}
    </section>
  )
}
