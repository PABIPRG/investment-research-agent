import { actionLabels, runLabels, instant, type StrategyView, type Run } from './model.js'
import { backtestConclusion } from './strategy-records.js'
import { dataOrigin } from './strategy-run.js'
import css from '../Business.module.css'
import panel from '../shared/Panel.module.css'
import local from './Strategy.module.css'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { TableScroll } from '../shared/TableScroll.js'
const runCols: ColKind[] = ['metric', 'entity', 'wide', 'medium']
const runsFields = ['操作 / 时间', '范围', '结果', '关联记录']
export function outcome(r: Run) {
  if (r.error) return r.error
  if (r.result?.skipped) return r.result.skipped
  if (r.action === 'schedule' && r.result?.automation) {
    const plan = r.result.automation
    return plan.enabled
      ? `${plan.strategy_ids.length} 项策略，工作日 ${plan.daily_time}（北京时间）；候选和预案应用仍需确认`
      : '后台计划已停止，既有验证记录保留'
  }
  if (r.action === 'accept_suggestion') return '已保存为待验证候选；未自动加入后台计划'
  if (r.action === 'events')
    return `${r.result?.event_count ?? 0} 条来源事件；${r.result?.note || '候选单独研究，保存仍需确认'}`
  if (r.action === 'recall')
    return `${r.result?.suggestions?.length ?? 0} 项召回建议；${r.result?.note || '等待确认，不沿用旧验证结论'}`
  if (r.result?.backtest)
    return `${backtestConclusion(r.result.backtest.verification_status)} · ${dataOrigin(r.result.backtest.data_mode)}`
  if (r.result?.evolution) {
    const e = r.result.evolution
    return (
      e.data_note ||
      (e.applied
        ? `${e.actions?.length ?? 0} 项调整已生效`
        : e.actions?.length
          ? `评估时提出了 ${e.actions.length} 项调整建议`
          : '这次没有调整建议')
    )
  }
  return r.action === 'create'
    ? '已保存候选，等待回测'
    : r.action === 'retire'
      ? '已停止参与验证'
      : '查看操作记录'
}
export function RunHistory({
  view,
  open,
  embedded = false,
}: {
  view: StrategyView
  open: (id: string) => void
  embedded?: boolean
}) {
  if (!view.runs.length) return null
  return (
    <details className={embedded ? local.historyEmbedded : `${panel.panel} ${local.history}`}>
      <summary>最近运行记录 · {view.runs.length} 条（最多 30 条）</summary>
      <TableScroll className={panel.bleed}>
        <table
          data-records="runs"
          className={css.table}
          style={{ minWidth: tableMinWidth(runCols) }}
        >
          <TableCols cols={runCols} />
          <thead>
            <tr>
              {runsFields.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.runs.map((r) => {
              const subjects = view.strategies.filter(
                (s) => s.id === r.strategy_id || r.subjects?.includes(s.id),
              )
              return (
                <tr key={r.id}>
                  <td>
                    {actionLabels[r.action]}
                    <small>{instant(r.created_at)}</small>
                  </td>
                  <td data-label={runsFields[1]} data-wide>
                    <ExpandableText
                      text={
                        r.action === 'schedule'
                          ? '后台约定'
                          : r.action === 'events'
                            ? '计划内证券新闻'
                            : r.action === 'recall'
                              ? '计划内归档'
                              : r.strategy_id === 'strategy_pool'
                                ? '全池'
                                : subjects[0]?.name || '策略记录'
                      }
                      label="运行范围"
                      lines={1}
                    />
                  </td>
                  <td data-label={runsFields[2]} data-wide>
                    <strong>{runLabels[r.status] || '状态待核对'}</strong>
                    <ExpandableText text={outcome(r)} label="运行结果" lines={2} tone="muted" />
                  </td>
                  <td data-label={runsFields[3]} data-wide>
                    {subjects.map((s) => (
                      <button key={s.id} onClick={() => open(s.id)}>
                        {s.name}
                      </button>
                    ))}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </TableScroll>
    </details>
  )
}
