import { ExpandableText } from '../shared/ExpandableText.js'
import type { LegacyStrategyArchive, Strategy } from './model.js'

export function StrategySecuritiesCell({ strategy }: { strategy: Strategy }) {
  const band = strategy.universe
  const text = band
    ? `${band.canonical_name} · 纳入 ${band.member_count} 只 · ${band.as_of}`
    : strategy.securities.map((s) => `${s.name} ${s.code}`).join('\n')
  return (
    <td data-label="证券">
      <ExpandableText text={text || '—'} label="策略证券" />
    </td>
  )
}

export function StrategyIdentityCell({
  strategy,
  archive,
  open,
  titleClassName,
}: {
  open?: () => void
  titleClassName?: string
  strategy: Strategy
  archive?: LegacyStrategyArchive
}) {
  return (
    <>
      {open ? (
        <button className={titleClassName} onClick={open}>
          <strong>{strategy.name}</strong>
        </button>
      ) : (
        <ExpandableText text={strategy.name} label="策略名称" lines={1} tone="strong" />
      )}
      {strategy.restore?.mode === 'complete' ? (
        <small>
          已恢复完整运行态 · {strategy.restore.shadow_days} 日净值 · {strategy.restore.evolutions}{' '}
          项进化
          {strategy.restore.derived_strategies
            ? ` · ${strategy.restore.derived_strategies} 个衍生`
            : ''}
        </small>
      ) : archive?.evolutions?.length ? (
        <small>
          导入时已应用 {archive.evolutions.length} 项进化 · {archive.shadow_days.length} 日净值
        </small>
      ) : null}
    </>
  )
}
