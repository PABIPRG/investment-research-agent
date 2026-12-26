import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { StatusTag } from '../shared/StatusTag.js'
import { adjustmentExplanation, type Adjustment } from './strategy-adjustment.js'
import { OutdatedProposal } from './StrategyLifecycle.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import type { Edit } from './model.js'
import local from './StrategyDetails.module.css'
import styles from './StrategyProposal.module.css'

type Proposal = { actions: Adjustment[]; preview_status: string; preview_token: string }
export function StrategyProposal({
  preview,
  item,
  edit,
  primary,
}: {
  preview?: Proposal
  item: StrategyInventoryItem
  edit: (e: Edit) => void
  primary: () => void
}) {
  if (!preview?.actions?.length || preview.preview_status === 'applied') return null
  const changes = preview.actions.map(adjustmentExplanation)
  const actionable = item.actionCount > 0 && !item.runningAction && !item.waitingForSource
  const headline = changes.length === 1 ? '建议' + changes[0].label : `${changes.length} 项调整建议`
  const title = actionable
    ? headline
    : changes.length === 1
      ? '上次' + headline
      : `上次有 ${changes.length} 项调整建议`
  return (
    <section className={local.section} aria-label="调整建议">
      <div className={local.sectionHead}>
        <h3 className={styles.title}>{title}</h3>
        {actionable ? (
          <StatusTag tone="warn">等你决定</StatusTag>
        ) : item.waitingForSource ? (
          <StatusTag tone="warn">{item.stateLabel}</StatusTag>
        ) : item.outdated ? (
          <OutdatedProposal item={item} primary={primary} />
        ) : null}
      </div>
      {changes.map(({ label, why, impact }, i) => (
        <div className={styles.change} key={i}>
          {changes.length > 1 && (
            <strong>
              {i + 1}. {label}
            </strong>
          )}
          <dl className={styles.explain}>
            <div>
              <dt>为什么</dt>
              <dd>{why}</dd>
            </div>
            {actionable && impact && (
              <div>
                <dt>确认后</dt>
                <dd>{impact}</dd>
              </div>
            )}
          </dl>
        </div>
      ))}
      {actionable ? (
        <div className={styles.choose}>
          <Button
            variant="primary"
            onClick={() =>
              edit({
                action: 'apply',
                strategy: item.strategy,
                token: preview.preview_token,
                adjustments: preview.actions,
              })
            }
          >
            查看调整详情
          </Button>
          <span>下一步再确认，现在的策略保持不变。</span>
        </div>
      ) : (
        <p className={local.policyNote}>
          {item.band === 'stopped'
            ? '这条策略已停止跟踪，不能再采纳这份建议。'
            : item.waitingForSource
              ? '绑定资料源后再评估和采纳建议。'
              : item.runningAction
                ? '正在更新，完成后再查看最新建议。'
                : item.outdated
                  ? '这份建议已失效。重新评估后，再决定是否调整。'
                  : '暂时无法确认这份建议是否有效，请刷新后再看。'}
        </p>
      )}
    </section>
  )
}
