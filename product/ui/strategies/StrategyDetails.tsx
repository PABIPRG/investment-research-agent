import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DetailPanel } from '../DetailPanel.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { StrategyDetailHeader } from './StrategyDetailHeader.js'

import { StrategyOverview } from './StrategyOverview.js'
import { StrategyTrades } from './StrategyTrades.js'
import { StrategyDetailRecords, BacktestDetails } from './StrategyDetailRecords.js'
import { StrategyProposal } from './StrategyProposal.js'
import { EvolutionProgress } from './EvolutionProgress.js'
import { useEvolutionRecords } from './useEvolutionRecords.js'
import { StrategyEvolutionHistory } from './StrategyEvolutionHistory.js'
import { strategyFamily } from './strategy-family.js'
import { StrategyFamilyTree } from './StrategyFamilyTree.js'
import { strategyReturnTab, type StrategyReturnTarget } from './strategy-return.js'
import { ownPreview, strategyInventory, type StrategyInventoryItem } from './strategy-progress.js'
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
  recover,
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
  recover: (item: StrategyInventoryItem) => void
  returnTarget?: StrategyReturnTarget
  feedback?: string
  initialTab?: Tab
  clearReturn: () => void
  open: (id: string) => void
}) {
  const returnedSignal = returnTarget?.strategy === s.id ? returnTarget.signal : undefined
  const [tab, updateTab] = useState<Tab>(strategyReturnTab(returnTarget, s.id) ?? initialTab)
  const [fromOverview, setFromOverview] = useState(false)
  const [familySelection, setFamilySelection] = useState<string[]>()
  const family = strategyFamily(view.strategies, s)
  useEffect(() => {
    if (!family.available) setFamilySelection(undefined)
  }, [family.available])
  const evolution = useEvolutionRecords(s, view, tab === 'evolution')
  const setTab = (value: Tab) => {
    setFromOverview(false)
    updateTab(value)
    clearReturn()
  }
  const [moreOpen, setMoreOpen] = useState(false)
  const records = useRef<HTMLDivElement>(null)
  const proposal = useRef<HTMLDivElement>(null)
  const items = strategyInventory(view)
  const workflow = items.find((i) => i.strategy.id === s.id)!
  const preview = ownPreview(view, s.id)
  const runs = view.runs.filter((r) => r.strategy_id === s.id || r.subjects?.includes(s.id))
  const requested = returnTarget?.strategy === s.id ? returnTarget.run : undefined
  const linked = runs.find(
    (r) => r.id === requested && r.strategy_id === s.id && r.action === 'backtest',
  )
  const signals = (view.strategy_signals ?? []).filter((p) => p.strategy_id === s.id)
  useEffect(() => {
    const targetTab = strategyReturnTab(returnTarget, s.id)
    if (!targetTab) return
    setFamilySelection(undefined)
    setFromOverview(false)
    updateTab(targetTab)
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
  const showHistory = () => {
    evolution.setFilter({ page: 1, changesOnly: false })
    setTab('evolution')
    setFromOverview(true)
    requestAnimationFrame(() => proposal.current?.focus())
  }
  const back = () => {
    setTab('overview')
    requestAnimationFrame(() =>
      records.current
        ?.querySelector<HTMLButtonElement>('[data-open-history]')
        ?.focus({ preventScroll: true }),
    )
  }
  const leave = fromOverview ? back : close
  const primary = () => {
    if (workflow.sourceAction) return recover(workflow)
    if (workflow.nextAction === 'proposal') {
      setTab('evolution')
      requestAnimationFrame(() => proposal.current?.focus())
    } else if (workflow.nextAction === 'records') {
      showRecord('[data-run-history]')
    } else edit({ action: workflow.nextAction, strategy: s })
  }
  return (
    <>
      <DetailPanel
        deferReminders
        stableHeight="tall"
        title={s.name}
        titleContent={<span className={page.detailTitle}>{s.name}</span>}
        close={leave}
        returnTo={fromOverview ? '概览' : returnTo}
        footer={
          <Button variant="outline" className={page.mobileReturn} onClick={leave}>
            返回{fromOverview ? '概览' : (returnTo ?? '策略列表')}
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
            openFamily={family.available ? () => setFamilySelection([]) : undefined}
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
                  进化记录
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
            {requested && (
              <section aria-label="对话关联回测">
                <h3>对话中的这次回测</h3>
                {linked?.result?.backtest ? (
                  <BacktestDetails
                    expanded
                    strategy={{
                      ...s,
                      backtest: linked.result.backtest,
                      verification_status: linked.result.backtest.verification_status,
                    }}
                  />
                ) : (
                  <p>
                    {linked?.error ||
                      (linked
                        ? '尚无完整报告'
                        : '近期记录中未找到这次回测。下方展示策略当前状态。')}
                  </p>
                )}
              </section>
            )}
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
                evolution={evolution}
                showHistory={showHistory}
                showRules={() => showRecord('[data-backtest-report]')}
              />
            )}
            {tab === 'trades' && (
              <StrategyTrades
                signals={signals}
                returnedSignal={returnedSignal}
                limited={(view.strategy_signals?.length ?? 0) >= 100}
              />
            )}
            {tab === 'evolution' && (
              <div ref={proposal} tabIndex={-1} className={local.stack}>
                {returnTarget?.strategy === s.id &&
                  returnTarget.preview &&
                  returnTarget.preview !== preview?.preview_token && (
                    <p className={local.feedback}>
                      这条提醒里的建议已经变了。请查看最新建议和进化记录。
                    </p>
                  )}
                <StrategyProposal preview={preview} item={workflow} primary={primary} edit={edit} />
                <StrategyEvolutionHistory
                  hasProposal={!!preview?.actions?.length && preview.preview_status !== 'applied'}
                  evolution={evolution}
                  family={family}
                  openFamily={setFamilySelection}
                />
                <details className={local.disclosure}>
                  <summary>
                    {s.asset_pool
                      ? '如何评估和换股'
                      : view.legacy_archive?.[s.id] || s.restore
                        ? '评估条件和导入记录'
                        : '这条策略怎么评估'}
                  </summary>
                  <div className={local.disclosureBody}>
                    <EvolutionProgress view={view} strategy={s} item={workflow} />
                  </div>
                </details>
              </div>
            )}
            {tab === 'rules' && <StrategyDetailRecords strategy={s} view={view} runs={runs} />}
          </div>
        </div>
      </DetailPanel>
      {familySelection && family.available && (
        <StrategyFamilyTree
          current={s}
          generated={familySelection}
          family={family}
          items={items}
          open={open}
          close={() => setFamilySelection(undefined)}
        />
      )}
    </>
  )
}
