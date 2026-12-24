export type ColKind =
  | 'short'
  | 'narrow'
  | 'status'
  | 'compact'
  | 'metric'
  | 'actions'
  | 'actionsWide'
  | 'medium'
  | 'entity'
  | 'wide'

const widths: Record<Exclude<ColKind, 'wide'>, number> = {
  short: 84,
  narrow: 96,
  status: 108,
  compact: 112,
  metric: 140,
  actions: 140,
  actionsWide: 164,
  medium: 168,
  entity: 176,
}

/** 计算包含弹性长文列在内的表格最小宽度，防止窄屏压扁长文列。 */
export function tableMinWidth(cols: readonly ColKind[], wideMin = 200): number {
  return cols.reduce((sum, kind) => sum + (kind === 'wide' ? wideMin : widths[kind]), 0)
}

/** 按数据语义为固定布局表格声明列宽；wide 列自动占据剩余弹性宽度。 */
export function TableCols({ cols }: { cols: readonly ColKind[] }) {
  return (
    <colgroup>
      {cols.map((kind, index) => (
        <col
          key={`${kind}-${index}`}
          style={kind === 'wide' ? undefined : { width: `${widths[kind]}px` }}
        />
      ))}
    </colgroup>
  )
}
