import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import type { Connection } from './model.js'
import type { Impact } from '../../source-agreements.js'
import { request, purpose } from './agreement-model.js'
import { TargetName, BoundTo } from './SourceBinding.js'
import { RevisionImpact } from './RevisionImpact.js'
import css from './Agreements.module.css'

const labels: Record<string, string> = {
  execution: '研究',
  attempt: '证据',
  decision: '联系判断',
  source_event: '触发记录',
  schedule: '日历检查',
  backtest: '回测',
  backtest_summary: '回测摘要',
  delivery: '成果',
  tool: '研究资料',
  definition: '策略依据',
  context: '会话依据',
}
export function History({ impact }: { impact: Impact }) {
  if (!impact.history.length) return null
  return (
    <details className={css.explain}>
      <summary>历史使用记录 · 不阻止移除</summary>
      <p>
        {impact.history
          .map((h) => (labels[h.kind] ?? '关联记录') + ' ' + h.total + ' 项')
          .join('，')}
        。历史记录保留，移除后受授权限制的明细和下载将不可用。
      </p>
    </details>
  )
}

export function ConnectionUsage({
  account,
  close,
  choose,
  remove,
}: {
  account: Connection
  close: () => void
  choose: (target: string) => void
  remove: () => void
}) {
  const [impact, show] = useState<Impact>()
  const [error, fail] = useState('')
  const [version, refresh] = useState(0)
  useEffect(() => {
    let current = true
    show(undefined)
    fail('')
    request<Impact>('impact', { connection_id: account.connection_id })
      .then((data) => {
        if (current) show(data)
      })
      .catch(() => {
        if (current) fail('暂时无法读取依赖，请刷新清单。')
      })
    return () => {
      current = false
    }
  }, [version, account.connection_id])
  return (
    <DetailPanel
      title={'使用情况 · ' + account.display_name}
      close={close}
      stableHeight="tall"
      footer={
        <div className={css.footer}>
          <Button variant="ghost" onClick={() => refresh((n) => n + 1)}>
            刷新清单
          </Button>
          {impact?.removable && (
            <Button variant="ghost" onClick={remove}>
              处理依赖并移除
            </Button>
          )}
          <Button variant="primary" onClick={close}>
            完成
          </Button>
        </div>
      }
    >
      <div className={css.stack}>
        {error ? (
          <p role="alert">{error}</p>
        ) : !impact ? (
          <p role="status">正在核对…</p>
        ) : (
          <>
            <strong>当前有 {impact.items.length} 项依赖这条连接</strong>
            <p className={css.subtle}>
              这里包括备用来源和暂停中的任务。停用会立即阻止继续访问，已有约定仍保留。
            </p>
            {impact.routes.length > 0 && <p>取数偏好 · {impact.routes.map(purpose).join('、')}</p>}
            {impact.shared > 0 && <p>还有 {impact.shared} 个账户使用同一接口。</p>}
            <History impact={impact} />
            <RevisionImpact key={account.connection_id} account={account} />
            <ul className={css.list}>
              {impact.items.map((t) => (
                <li className={css.row} key={t.key}>
                  <div className={css.line}>
                    <div className={css.grow}>
                      <TargetName target={t} />
                    </div>
                    {t.kind !== 'once' && (
                      <Button variant="ghost" onClick={() => choose(t.key)}>
                        查看来源约定
                      </Button>
                    )}
                  </div>
                  {t.references.some((r) => r.role === 'reference') && (
                    <span>本次做T观察的低吸参考价来自此连接</span>
                  )}
                  <BoundTo
                    bindings={t.needs.filter((n) => t.references.some((r) => r.key === n.key))}
                  />
                  {t.activity.collecting && <span>正在取数</span>}
                  {!!t.activity.jobs && <span>{t.activity.jobs} 项待执行或进行中</span>}
                  {!!t.activity.notifications && (
                    <span>{t.activity.notifications} 条待发或发送中</span>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </DetailPanel>
  )
}
