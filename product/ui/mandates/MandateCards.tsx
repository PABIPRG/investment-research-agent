import { matchesTrigger, nextTrigger } from './triggers.js'
import { mandateName } from '../business-model.js'
import { EntityTypeMark } from '../entities/EntityTypeMark.js'
import { channelLabels } from '../notifications/model.js'
import { mandateCode, sourceProblem } from './model.js'
import { isIndexScope } from '../../index-alert.js'
import { MandateStatus } from './MandateStatus.js'
import { detailProgress } from './detail-model.js'
import type { MandateController } from './useMandates.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import css from './Cards.module.css'
export function MandateCards({ model }: { model: MandateController }) {
  const { items, filter, error, setSelected } = model
  const rows = items.filter(
    (x) => (filter === 'all' || x.mandate.status === filter) && matchesTrigger(x, model.trigger),
  )
  if (!error && !rows.length)
    return <p className={css.empty}>没有符合筛选的委托，试试其他状态或跟进方式。</p>
  const ordered = rows
    .map((x, index) => ({ x, index, attention: attentionOf(x) }))
    .sort((a, b) => rank[a.attention] - rank[b.attention] || a.index - b.index)
  return (
    <div className={css.grid} role="list" aria-label="委托卡片">
      {ordered.map(({ x, attention }) => {
        const progress = detailProgress(x)
        const index = isIndexScope(x.revision.scope)
        const gap = x.effective_rule?.cooldown_minutes ?? 60
        const channels = (x.revision.contact_policy?.channels || ['app'])
          .map((c) => channelLabels[c] || c)
          .join('、')
        const basis =
          x.execution_mode === 'program_price'
            ? index
              ? '指数点位跟进'
              : '价格跟进'
            : x.requires_comparison_baseline === false
              ? '无需首次研究'
              : x.baseline
                ? '已完成首次研究'
                : '待完成首次研究'
        const source = progress.monitoring
          ? ''
          : sourceProblem(x) ||
            (x.decisions?.[0]?.condition_result === 'unknown' ? '资料待补充' : '')
        return (
          <article
            className={css.card}
            role="listitem"
            key={x.mandate.mandate_id}
            data-attention={attention === 'none' ? undefined : attention}
            data-huohuo-context={serializeEntityContext({
              kind: 'mandate',
              id: x.mandate.mandate_id,
              name: mandateName(x),
              revision: x.mandate.current_revision,
              status: x.mandate.status,
              code: mandateCode(x),
            })}
          >
            <header className={css.heading}>
              <div>
                <h2>
                  {x.revision.basis?.entity_confirmation?.entity_type_code ? (
                    <EntityTypeMark code={x.revision.basis.entity_confirmation.entity_type_code}>
                      {mandateName(x)}
                    </EntityTypeMark>
                  ) : (
                    mandateName(x)
                  )}
                </h2>
                <span className={css.code}>{mandateCode(x)}</span>
              </div>
              <MandateStatus
                state={
                  x.mandate.status === 'paused'
                    ? 'paused'
                    : (x.monitoring?.status ?? x.mandate.status)
                }
              />
            </header>
            <p className={css.goal}>
              {index ? x.contact_rule_description || '点位条件待核对' : x.revision.goal}
            </p>
            <dl className={css.facts}>
              <dt>进展</dt>
              <dd className={css.progress} data-tone={attention === 'none' ? undefined : 'warning'}>
                {x.mandate.status === 'pending_requirements' ? '等待补充研究范围' : progress.title}
              </dd>
              <dt>接下来</dt>
              <dd>{nextTrigger(x)}</dd>
              <dt>提醒</dt>
              <dd>
                {index
                  ? gap
                    ? `首次满足即提醒，间隔至少 ${gap} 分钟`
                    : '首次满足与再次进入时提醒'
                  : x.contact_rule_description || '待核对'}
              </dd>
            </dl>
            <footer className={css.footer}>
              <div>
                <span>
                  {source || basis} · {x.counts?.evidence ?? x.evidence.length} 条依据
                </span>
                {channels !== channelLabels.app && <span>{channels}</span>}
              </div>
              <button onClick={() => setSelected(x.mandate.mandate_id)}>详情</button>
            </footer>
          </article>
        )
      })}
    </div>
  )
}

type Attention = 'input' | 'failed' | 'source' | 'none'
const rank: Record<Attention, number> = { input: 0, failed: 1, source: 2, none: 3 }
function attentionOf(x: MandateController['items'][number]): Attention {
  if (x.mandate.status === 'pending_requirements') return 'input'
  if (x.mandate.status !== 'tracking') return 'none'
  if (x.monitoring?.status) return 'source'
  const { latest, monitoring } = detailProgress(x)
  if (monitoring) return monitoring.attention ? 'source' : 'none'
  if (latest?.status === 'failed' || latest?.status === 'interrupted') return 'failed'
  if (sourceProblem(x)) return 'source'
  if (x.decisions?.[0]?.condition_result === 'unknown') return 'source'
  return 'none'
}
