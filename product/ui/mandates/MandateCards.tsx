import { matchesTrigger, nextTrigger } from './triggers.js'
import { mandateName } from '../business-model.js'
import { channelLabels } from '../notifications/model.js'
import { sourceReason, statuses } from './model.js'
import { detailProgress } from './detail-model.js'
import type { MandateController } from './useMandates.js'
import css from './Cards.module.css'
export function MandateCards({ model }: { model: MandateController }) {
  const { items, filter, error, setSelected } = model
  const rows = items.filter(
    (x) => (filter === 'all' || x.mandate.status === filter) && matchesTrigger(x, model.trigger),
  )
  if (!error && !rows.length)
    return <p className={css.empty}>没有符合筛选的委托，试试其他状态或跟进方式。</p>
  return (
    <div className={css.grid} role="list" aria-label="委托卡片">
      {rows.map((x) => {
        const progress = detailProgress(x)
        const basis =
          x.execution_mode === 'program_price'
            ? '价格跟进'
            : x.requires_comparison_baseline === false
              ? '无需研究基准'
              : x.baseline
                ? '已有研究基准'
                : '待建立基准'
        const source =
          x.source_check?.status && x.source_check.status !== 'ok'
            ? sourceReason(x.source_check.detail)
            : x.decisions?.[0]?.condition_result === 'unknown'
              ? '资料待补充'
              : ''
        return (
          <article className={css.card} role="listitem" key={x.mandate.mandate_id}>
            <header className={css.heading}>
              <div>
                <h2>{mandateName(x)}</h2>
                <span className={css.code}>{x.revision.scope.entity_id.split(':').at(-1)}</span>
              </div>
              <span className={css.status} data-state={x.mandate.status}>
                {statuses[x.mandate.status] || '状态待核对'}
              </span>
            </header>
            <p className={css.goal}>原始目标：{x.revision.goal}</p>
            <dl className={css.facts}>
              <dt>进展</dt>
              <dd className={css.progress}>
                {x.mandate.status === 'pending_requirements' ? '等待补充研究范围' : progress.title}
              </dd>
              <dt>接下来</dt>
              <dd>{nextTrigger(x)}</dd>
              <dt>提醒</dt>
              <dd>{x.contact_rule_description || '待核对'}</dd>
            </dl>
            <footer className={css.footer}>
              <div>
                <span>
                  {source || basis} · {x.counts?.evidence ?? x.evidence.length} 条依据
                </span>
                <span>
                  {(x.revision.contact_policy?.channels || ['app'])
                    .map((c) => channelLabels[c] || c)
                    .join('、')}
                </span>
              </div>
              <button onClick={() => setSelected(x.mandate.mandate_id)}>详情</button>
            </footer>
          </article>
        )
      })}
    </div>
  )
}
