import { ExpandableText } from '../shared/ExpandableText.js'
import type { LegacyStrategyArchive, Strategy } from './model.js'

export function StrategyIdentityCell({
  strategy,
  archive,
}: {
  strategy: Strategy
  archive?: LegacyStrategyArchive
}) {
  return (
    <>
      <ExpandableText text={strategy.name} label="策略名称" lines={1} tone="strong" />
      <ExpandableText
        text={strategy.securities.map((item) => item.name).join('、')}
        label="策略证券"
        lines={2}
        tone="muted"
      />
      {archive?.evolutions?.length ? (
        <small>
          导入时已应用 {archive.evolutions.length} 项进化 · {archive.shadow_days.length} 日净值
        </small>
      ) : null}
    </>
  )
}
