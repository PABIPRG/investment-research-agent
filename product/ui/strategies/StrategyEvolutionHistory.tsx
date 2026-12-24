import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { instant } from './model.js'
import { evolutionCopy } from './strategy-evolution.js'
import type { EvolutionRecords } from './useEvolutionRecords.js'
import type { StrategyFamily } from './strategy-family.js'
import local from './StrategyEvolutionHistory.module.css'

export function StrategyEvolutionHistory({
  evolution,
  hasProposal,
  family,
  openFamily,
}: {
  hasProposal: boolean
  evolution: EvolutionRecords
  family: StrategyFamily
  openFamily: (childIds: string[]) => void
}) {
  const { records, page, changesOnly, setFilter, error, retry } = evolution
  if (error)
    return (
      <div className={local.head} role="status">
        <span>进化记录暂时无法读取。</span>
        <Button variant="outline" onClick={retry}>
          重新读取
        </Button>
      </div>
    )
  if (!records) return <p role="status">正在读取进化记录…</p>
  if (!records.total) return hasProposal ? null : <p className={local.empty}>还没有评估记录。</p>
  const pages = Math.ceil((changesOnly ? records.changed_total : records.total) / records.page_size)
  return (
    <section className={local.history} aria-label="进化记录">
      <div className={local.head}>
        <span>
          {hasProposal && '此前的评估 · '}
          {changesOnly ? `有变化的 ${records.changed_total} 条` : `共 ${records.total} 条记录`}
        </span>
        {(records.changed_total < records.total || changesOnly) && (
          <button
            type="button"
            className={local.changes}
            aria-pressed={changesOnly}
            onClick={() => setFilter({ page: 1, changesOnly: !changesOnly })}
          >
            只看有变化的记录
          </button>
        )}
      </div>
      <div aria-live="polite">
        {records.events.map((event) => {
          const { title, detail, childIds } = evolutionCopy(event)
          const children = childIds.filter((id) => family.members.has(id))
          return (
            <article key={event.id} className={local.row}>
              <div className={local.meta}>
                <time>{instant(event.created_at)}</time>
                {event.changed && <span>{event.automatic ? '已自动生效' : '已生效'}</span>}
              </div>
              <div>
                <strong>{title}</strong>
                {detail && <p>{detail}</p>}
                {childIds.length > 0 &&
                  (children.length && family.available ? (
                    <button
                      type="button"
                      className={local.family}
                      onClick={() => openFamily(children)}
                    >
                      {children.length === childIds.length
                        ? `查看这 ${children.length} 条新策略`
                        : '查看仍在列表中的新策略'}
                    </button>
                  ) : (
                    <p>这些新策略已不在当前列表中。</p>
                  ))}
              </div>
            </article>
          )
        })}
        {!records.events.length && (
          <p className={local.empty}>
            {changesOnly ? '之前的评估没有改变策略。' : '本页没有记录。'}
          </p>
        )}
      </div>
      {(pages > 1 || page > 1) && (
        <div className={local.pager}>
          <Button
            variant="outline"
            disabled={page <= 1}
            onClick={() => setFilter({ page: page - 1, changesOnly })}
          >
            上一页
          </Button>
          <span>
            {page} / {pages}
          </span>
          <Button
            variant="outline"
            disabled={page >= pages}
            onClick={() => setFilter({ page: page + 1, changesOnly })}
          >
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}
