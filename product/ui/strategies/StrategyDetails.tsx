import { useEffect, useId, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { StrategyOverview } from './StrategyOverview.js'
import { StrategyDetailRecords } from './StrategyDetailRecords.js'
import { EvolutionProgress } from './EvolutionProgress.js'
import { strategyReturnTab, type StrategyReturnTarget } from './strategy-return.js'
import { ownPreview, strategyInventory } from './strategy-progress.js'
import { actionLabels, type Edit, type Strategy, type StrategyView } from './model.js'
import local from './StrategyDetails.module.css'

type Tab = 'overview' | 'trades' | 'evolution' | 'rules'
export function StrategyDetails({
  strategy: s,
  view,
  close,
  returnTo,
  edit,
  open,
  initialTab = 'overview',
  clearReturn,
  feedback,
  returnTarget,
}: {
  strategy: Strategy
  view: StrategyView
  close: () => void
  returnTo?: string
  edit: (e: Edit) => void
  returnTarget?: StrategyReturnTarget
  feedback?: string
  initialTab?: Tab
  clearReturn: () => void
  open: (id: string) => void
}) {
  const returnedSignal = returnTarget?.strategy === s.id ? returnTarget.signal : undefined
  const [tab, updateTab] = useState<Tab>(strategyReturnTab(returnTarget, s.id) ?? initialTab)
  const setTab = (value: Tab) => {
    updateTab(value)
    clearReturn()
  }
  const [moreOpen, setMoreOpen] = useState(false)
  const moreId = useId()
  const records = useRef<HTMLDivElement>(null)
  const proposal = useRef<HTMLDivElement>(null)
  const workflow = strategyInventory(view).find((i) => i.strategy.id === s.id)!
  const preview = ownPreview(view, s.id)
  const runs = view.runs.filter((r) => r.strategy_id === s.id || r.subjects?.includes(s.id))
  const signals = (view.strategy_signals ?? []).filter((p) => p.strategy_id === s.id)
  useEffect(() => {
    const targetTab = strategyReturnTab(returnTarget, s.id)
    if (targetTab) updateTab(targetTab)
  }, [returnTarget, s.id])
  useEffect(() => {
    if (tab === 'trades' && returnedSignal)
      requestAnimationFrame(() => {
        const el = records.current?.querySelector<HTMLElement>('[data-returned-signal="true"]')
        el?.focus()
        el?.scrollIntoView({ block: 'center' })
      })
  }, [tab, returnedSignal])
  const showRecord = (selector: string) => {
    setTab('rules')
    requestAnimationFrame(() => {
      const el = records.current?.querySelector<HTMLDetailsElement>(selector)
      if (el) {
        el.open = true
        el.querySelector('summary')?.focus()
        el.scrollIntoView({ block: 'start' })
      }
    })
  }
  const primary = () => {
    if (workflow.nextAction === 'proposal') {
      setTab('evolution')
      requestAnimationFrame(() => proposal.current?.focus())
    } else if (workflow.nextAction === 'records') {
      showRecord('[data-run-history]')
    } else edit({ action: workflow.nextAction, strategy: s })
  }
  return (
    <DetailPanel
      stableHeight
      title={s.name}
      close={close}
      returnTo={returnTo}
      selectionContext={serializeEntityContext({
        kind: 'strategy',
        id: s.id,
        name: s.name,
        revision: s.revision,
        status: s.status,
        securities: s.securities.map((x) => `${x.code} ${x.name}`),
      })}
    >
      <div className={local.stack}>
        <div className={local.heroTop}>
          <span className={local.targets}>
            {s.securities.map((x) => `${x.name} (${x.code})`).join('、')}
          </span>
          <button
            className={local.moreToggle}
            aria-expanded={moreOpen}
            aria-controls={moreId}
            onClick={() => setMoreOpen(!moreOpen)}
          >
            更多操作{' '}
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d={moreOpen ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <div id={moreId} hidden={!moreOpen} className={local.actionBar}>
            {(['backtest', 'shadow', 'evolve'] as const).map((action) => (
              <button
                key={action}
                disabled={
                  !!workflow.runningAction ||
                  (action !== 'backtest' && !['tracking', 'watch'].includes(workflow.band))
                }
                onClick={() => edit({ action, strategy: s })}
              >
                {actionLabels[action]}
              </button>
            ))}
            <button onClick={() => edit({ action: 'signal_policy', strategy: s })}>跟踪设置</button>
            {!['stopped', 'rejected'].includes(workflow.band) && (
              <button onClick={() => edit({ action: 'retire', strategy: s })}>停止验证</button>
            )}
            <button data-variant="danger" onClick={() => edit({ action: 'delete', strategy: s })}>
              删除策略
            </button>
          </div>
        </div>
        <ViewSwitch<Tab>
          className={local.tabs}
          label="策略详情分区"
          value={tab}
          options={{
            overview: '概览',
            trades: '交易记录',
            evolution: '进化历史',
            rules: '策略规则',
          }}
          onChange={setTab}
        />
        <div ref={records} className={local.stack}>
          {feedback && (
            <p className={local.feedback} role="status">
              {feedback}
            </p>
          )}
          {tab === 'overview' && (
            <StrategyOverview
              strategy={s}
              view={view}
              item={workflow}
              primary={primary}
              open={open}
              showRules={() => showRecord('[data-backtest-report]')}
            />
          )}
          {tab === 'trades' && (
            <section className={local.section} aria-label="模拟交易记录">
              <h3>模拟交易记录</h3>
              {!signals.length ? (
                <p>尚无模拟成交。</p>
              ) : (
                <div className={local.signalList}>
                  {signals.map((signal) => (
                    <article
                      key={signal.id}
                      className={local.signalRow}
                      data-returned-signal={signal.id === returnedSignal || undefined}
                      tabIndex={signal.id === returnedSignal ? -1 : undefined}
                    >
                      {signal.id === returnedSignal && <span className={local.pill}>本次提醒</span>}
                      <p>
                        <strong>
                          {signal.side === 'buy' ? '买入' : '卖出'} {signal.name}
                        </strong>{' '}
                        · {signal.trade_date} 开盘 {signal.price.toFixed(2)} 元 ×{' '}
                        {signal.quantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 股
                      </p>
                      <small>
                        信号日 {signal.signal_date} · 持仓 {signal.before_quantity.toFixed(4)} →{' '}
                        {signal.after_quantity.toFixed(4)} 股
                        {signal.realized_pnl == null
                          ? ''
                          : ` · 已实现 ${signal.realized_pnl.toFixed(2)} 元`}
                      </small>
                      <details>
                        <summary>通知记录</summary>
                        {signal.notifications.length
                          ? signal.notifications.map((n, i) => (
                              <p key={i}>
                                {n.channel} · {n.status} {n.detail}
                              </p>
                            ))
                          : signal.notification_state}
                      </details>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
          {tab === 'evolution' && (
            <div ref={proposal} tabIndex={-1} className={local.stack}>
              {returnTarget?.strategy === s.id &&
                returnTarget.preview &&
                returnTarget.preview !== preview?.preview_token && (
                  <p className={local.feedback}>
                    提醒对应的调整已发生变化，请查看当前预案和进化记录。
                  </p>
                )}
              <StrategyDetailRecords
                section="evolution"
                strategy={s}
                view={view}
                runs={runs}
                preview={preview ?? {}}
                ownPreview={!!preview}
                edit={edit}
                actionable={workflow.actionCount > 0 && !workflow.runningAction}
              />
              <details className={local.disclosure}>
                <summary>
                  {s.asset_pool
                    ? '跟踪依据与轮动'
                    : view.legacy_archive?.[s.id] || s.restore
                      ? '跟踪依据与旧档案'
                      : '跟踪依据'}
                </summary>
                <div className={local.disclosureBody}>
                  <EvolutionProgress view={view} strategy={s} item={workflow} />
                </div>
              </details>
            </div>
          )}
          {tab === 'rules' && (
            <StrategyDetailRecords
              section="rules"
              strategy={s}
              view={view}
              runs={runs}
              preview={preview ?? {}}
              ownPreview={!!preview}
              edit={edit}
              actionable={false}
            />
          )}
        </div>
      </div>
    </DetailPanel>
  )
}
