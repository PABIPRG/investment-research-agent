import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DetailPanel } from '../DetailPanel.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { StrategyDetailHeader } from './StrategyDetailHeader.js'
import { StrategyOverview } from './StrategyOverview.js'
import { StrategyTrades } from './StrategyTrades.js'
import { StrategyDetailRecords } from './StrategyDetailRecords.js'
import { EvolutionProgress } from './EvolutionProgress.js'
import { strategyReturnTab, type StrategyReturnTarget } from './strategy-return.js'
import { ownPreview, strategyInventory } from './strategy-progress.js'
import type { Edit, Strategy, StrategyView } from './model.js'
import page from './Strategy.module.css'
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
      deferReminders
      stableHeight="tall"
      title={s.name}
      titleContent={<span className={page.detailTitle}>{s.name}</span>}
      close={close}
      returnTo={returnTo}
      footer={
        <Button variant="outline" className={page.mobileReturn} onClick={close}>
          {returnTo ? '返回上一级策略' : '返回策略列表'}
        </Button>
      }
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
        <StrategyDetailHeader
          strategy={s}
          workflow={workflow}
          moreOpen={moreOpen}
          setMoreOpen={setMoreOpen}
          edit={edit}
        />
        <ViewSwitch<Tab>
          className={local.tabs}
          label="策略详情分区"
          value={tab}
          options={{
            overview: '概览',
            trades: '交易记录',
            evolution: (
              <>
                进化历史
                {workflow.actionCount > 0 && (
                  <span className={local.pendingDot} aria-hidden="true" />
                )}
              </>
            ),
            rules: '策略规则',
          }}
          onChange={setTab}
        />
        <div ref={records} className={local.stack} data-detail-content>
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
          {tab === 'trades' && <StrategyTrades signals={signals} returnedSignal={returnedSignal} />}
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
                item={workflow}
                primary={primary}
                edit={edit}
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
              item={workflow}
              primary={primary}
              edit={edit}
            />
          )}
        </div>
      </div>
    </DetailPanel>
  )
}
