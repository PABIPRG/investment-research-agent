import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Preview } from '../../source-agreements.js'
import css from './Agreements.module.css'

type Action = () => void
type Stage =
  | { kind: 'complete' }
  | { kind: 'unknown'; check: Action; lookup: Action }
  | { kind: 'preview'; plan: Preview['plan']; back: Action; commit: Action }
  | {
      kind: 'removing'
      remaining: number
      selected: number
      locate: Action
      refresh: Action
      review: Action
    }
  | { kind: 'inventory'; refresh: Action }

export function AgreementActions({
  stage,
  busy,
  quit,
}: {
  stage: Stage
  busy: boolean
  quit: Action
}) {
  if (stage.kind === 'complete')
    return (
      <div className={css.footer}>
        <Button variant="primary" onClick={quit}>
          完成
        </Button>
      </div>
    )
  return (
    <div className={css.footer}>
      {stage.kind === 'removing' &&
        (stage.remaining > 0 ? (
          <Button variant="outline" disabled={busy} onClick={stage.locate}>
            定位未处理项（{stage.remaining}）
          </Button>
        ) : (
          <span className={css.grow}>已选处理方式 {stage.selected} 项</span>
        ))}
      {stage.kind === 'unknown' ? (
        <Button variant="ghost" disabled={busy} onClick={stage.check}>
          核对当前状态
        </Button>
      ) : stage.kind === 'preview' ? (
        (stage.plan.operation === 'bind' || stage.plan.operation === 'remove') && (
          <Button variant="ghost" disabled={busy} onClick={stage.back}>
            返回修改
          </Button>
        )
      ) : (
        <Button variant="ghost" disabled={busy} onClick={stage.refresh}>
          刷新清单
        </Button>
      )}
      <Button variant="ghost" disabled={busy} onClick={quit}>
        {stage.kind === 'unknown' ? '关闭' : '取消'}
      </Button>
      {stage.kind === 'unknown' && (
        <Button variant="primary" disabled={busy} onClick={stage.lookup}>
          查询处理结果
        </Button>
      )}
      {stage.kind === 'preview' && (
        <Button variant="primary" disabled={busy} onClick={stage.commit}>
          {busy
            ? '正在提交…'
            : stage.plan.operation === 'remove'
              ? '确认处理并移除'
              : stage.plan.operation === 'grant_chat'
                ? '确认对话权限'
                : stage.plan.operation === 'bind_many' &&
                    stage.plan.items.some((item) => item.grants?.length)
                  ? '确认来源和权限'
                  : '确认保存约定'}
        </Button>
      )}
      {stage.kind === 'removing' && (
        <Button variant="primary" disabled={busy || stage.remaining > 0} onClick={stage.review}>
          核对移除方案
        </Button>
      )}
    </div>
  )
}
