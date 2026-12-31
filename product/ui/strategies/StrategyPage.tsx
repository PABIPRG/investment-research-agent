import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useSnapshot } from '../shared/useSnapshot.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { useState } from 'react'
import { StrategySourcePanel, type StrategySources } from './StrategySourcePanel.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import { useStrategyReturn } from './useStrategyReturn.js'
import { request, errorText } from '../shared/api.js'
import {
  actionLabels,
  instant,
  previewState,
  runLabels,
  type StrategyView,
  type Edit,
} from './model.js'
import { resultNotice } from './strategy-notice.js'
import { adjustmentExplanation } from './strategy-adjustment.js'
import { BackgroundPanel } from './BackgroundPanel.js'
import { PageActions } from './PageActions.js'
import { RunHistory } from './RunHistory.js'
import { CommandDialog } from './CommandDialog.js'
import { StrategyDetails } from './StrategyDetails.js'
import { StrategyInventory } from './StrategyInventory.js'
import { StrategyPluginsDialog } from './StrategyPluginsDialog.js'
import { StrategySummary } from './StrategySummary.js'
import { backgroundHold, scheduleRecovery } from './strategy-recover.js'
import page from '../shared/Page.module.css'
import css from '../Business.module.css'
import panel from '../shared/Panel.module.css'
import local from './Strategy.module.css'
export function StrategyPage() {
  const [sources, setSources] = useState<StrategySources>()
  const [commandError, setError] = useState('')
  const [notice, setNotice] = useState(''),
    [revision, refresh] = useState(0),
    [edit, setEdit] = useState<Edit>(),
    [pluginsOpen, setPluginsOpen] = useState(false),
    [detailFeedback, setDetailFeedback] = useState<{ id?: string; text: string }>()
  const snapshot = useSnapshot<StrategyView>(
    `strategies:${revision}`,
    (signal) => request('strategies', undefined, signal),
    {
      paused: !!edit,
      pollMs: (data) => (data.runs.some((r) => r.status === 'running') ? 3000 : 15000),
    },
  )
  const view = snapshot.data,
    loading = snapshot.loading
  const navigation = useStrategyReturn(view?.strategies)
  const hasStrategies = !!view?.strategies.length
  const waiting = view?.automation?.source_status === 'waiting_for_binding'
  const hold = backgroundHold(view?.automation)
  const active = waiting ? 0 : (view?.strategies.filter((s) => s.status === 'active').length ?? 0)
  const running = view?.runs.filter((run) => run.status === 'running') ?? []
  const backgroundJobs = view?.background_jobs?.length ?? 0
  const pool = view?.preview
  const outdatedPool = pool?.preview_status === 'stale' || pool?.preview_status === 'expired'
  const pendingPool =
    pool?.preview_status === 'pending' &&
    pool.valid === true &&
    typeof pool.preview_token === 'string' &&
    !!pool.preview_token
  const evaluatePool = () => {
    if (view && active) setEdit({ action: 'evolve', poolVersion: view.state_version })
  }
  const openStrategy = (id: string, tab?: 'overview' | 'evolution') => {
    navigation.open(id, tab)
    setDetailFeedback(undefined)
  }
  const openEdit = (e: Edit) => {
    navigation.clearReturn()
    setEdit(e)
  }
  const configure = () => setSources({ kind: 'configure' })
  const recommend = (targets: string[]) => setSources({ kind: 'recommend', targets })
  const recover = (item: StrategyInventoryItem) => {
    if (!view) return
    if (item.sourceAction === 'enable' || item.sourceAction === 'enroll') {
      const next = scheduleRecovery(view, item)
      if (next) openEdit(next)
      return
    }
    if (item.recovery === 'configure') return configure()
    const target = 'strategy/' + item.strategy.id
    if (item.recovery === 'bind') return recommend([target])
    setSources({ kind: 'manage', target })
  }
  return (
    <main className={`${page.surface} ${css.page} ${local.strategyPage}`}>
      <header className={`${page.header} ${css.header} ${local.routeHeader}`}>
        <div>
          <h1>验证与演进</h1>
        </div>
        <PageActions
          hasStrategies={hasStrategies}
          active={active}
          loading={loading}
          refreshing={snapshot.refreshing}
          onCreate={() => setEdit({ action: 'create' })}
          onEvolvePool={evaluatePool}
          onPlugins={() => setPluginsOpen(true)}
          onRefresh={snapshot.refresh}
        />
      </header>
      <ReadFeedback
        error={snapshot.error}
        failure={snapshot.failure}
        notice={notice}
        subject="策略与验证记录"
        hasData={!!view}
        at={snapshot.at}
        retry={snapshot.refresh}
        retrying={loading || snapshot.refreshing}
      />
      {commandError && <p role="alert">{commandError}</p>}
      <ReadStatus loading={loading} hasData={view !== undefined} label="正在加载策略与验证记录…" />
      {view && (
        <>
          {!view.preview.strategy_id && view.preview.actions?.length > 0 && (
            <section className={`${panel.panel} ${local.proposal}`}>
              <h2>全部策略的调整建议</h2>
              <p>
                {waiting
                  ? (hold?.label ?? '后台验证已关闭') + '，暂时只能查看原有建议。'
                  : pendingPool
                    ? '以下调整会一起生效，是否采纳由你决定。'
                    : outdatedPool
                      ? previewState(pool.preview_status)
                      : '暂时无法确认这份建议是否有效'}
              </p>
              {view.preview.actions.map((a: any, i: number) => (
                <p key={i}>
                  <strong>
                    {view.strategies.find((s) => s.id === (a.sid || a.parent))?.name ||
                      a.name ||
                      '新策略'}
                  </strong>{' '}
                  · 建议{adjustmentExplanation(a).label}。{adjustmentExplanation(a).why}
                </p>
              ))}
              {outdatedPool && active > 0 && (
                <button disabled={loading} onClick={evaluatePool}>
                  重新生成全池预案
                </button>
              )}
              {!waiting && pendingPool && (
                <button
                  onClick={() =>
                    setEdit({
                      action: 'apply',
                      poolVersion: view.state_version,
                      token: view.preview.preview_token,
                      adjustments: view.preview.actions,
                      strategies: view.strategies,
                    })
                  }
                >
                  查看调整详情
                </button>
              )}
            </section>
          )}
          {!view.strategies.length ? (
            <section className={`${panel.panel} ${local.empty}`} aria-label="建立策略">
              <h2>先建立一项策略</h2>

              <button data-variant="primary" onClick={() => setEdit({ action: 'create' })}>
                建立第一项策略
              </button>
            </section>
          ) : (
            <StrategyInventory
              view={view}
              open={openStrategy}
              edit={openEdit}
              recover={recover}
              batch={recommend}
            />
          )}
          {running.length > 0 && (
            <section className={`${panel.panel} ${local.running}`}>
              <h2>正在运行</h2>
              {running.map((r) => (
                <p key={r.id}>
                  {view.strategies.find((s) => s.id === r.strategy_id)?.name} ·{' '}
                  {actionLabels[r.action]} · {runLabels[r.status]}{' '}
                  <button
                    onClick={() =>
                      void request('strategy-command', { operation: 'cancel', run_id: r.id })
                        .then(() => refresh((v) => v + 1))
                        .catch((e) => setError(errorText(e)))
                    }
                  >
                    停止计算
                  </button>
                </p>
              ))}
            </section>
          )}
          <details className={`${panel.panel} ${local.operations}`}>
            <summary>
              <span>
                <strong>系统运行与记录</strong>
                <small>
                  {hold
                    ? '后台验证 · ' + hold.label
                    : view.automation?.enabled
                      ? `后台验证已开启${
                          view.automation.next_at
                            ? ` · 下次 ${instant(view.automation.next_at)}`
                            : ''
                        }`
                      : '后台验证已关闭'}
                </small>
              </span>
              <b>{backgroundJobs} 项后台记录</b>
            </summary>
            <StrategySummary view={view} />
            {!!view.automation?.strategy_ids.length && (
              <Button variant="outline" size="sm" onClick={() => setSources({ kind: 'manage' })}>
                管理回测资料源
              </Button>
            )}
            <BackgroundPanel view={view} edit={openEdit} embedded />
            <RunHistory view={view} open={openStrategy} embedded />
          </details>
          {navigation.target &&
            !navigation.details.length &&
            navigation.target.strategy !== 'pool' && (
              <p role="status">当前账户找不到链接中的策略。请核对策略是否已删除或已切换实例。</p>
            )}
          {navigation.details.map((strategy, index) => (
            <StrategyDetails
              key={strategy.id}
              strategy={strategy}
              view={view}
              close={navigation.close}
              returnTo={index > 0 ? '策略家族树' : undefined}
              edit={setEdit}
              recover={recover}
              open={navigation.open}
              feedback={detailFeedback?.id === strategy.id ? detailFeedback.text : undefined}
              initialTab={navigation.initialTab}
              returnTarget={navigation.target}
              clearReturn={navigation.clearReturn}
            />
          ))}
          {sources && (
            <StrategySourcePanel
              sources={sources}
              configure={configure}
              close={() => setSources(undefined)}
              refresh={snapshot.refresh}
            />
          )}
        </>
      )}
      {pluginsOpen && (
        <StrategyPluginsDialog
          close={() => {
            setPluginsOpen(false)
            refresh((v) => v + 1)
          }}
        />
      )}
      {edit && (
        <CommandDialog
          edit={edit}
          close={() => {
            setEdit(undefined)
            refresh((v) => v + 1)
          }}
          done={(r: any) => {
            // A previous command may finish after the user has opened another one.
            setEdit((current) => (current === edit ? undefined : current))
            const text = resultNotice(r, edit.action)
            setNotice(text)
            setDetailFeedback({ id: edit.strategy?.id, text })
            refresh((v) => v + 1)
          }}
        />
      )}
    </main>
  )
}
