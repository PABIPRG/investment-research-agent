import form from '../Form.module.css'

export function UniverseFields({
  name,
  asOf,
  onName,
  onAsOf,
  busy,
}: {
  name: string
  asOf: string
  onName: (value: string) => void
  onAsOf: (value: string) => void
  busy: boolean
}) {
  const useUniverse = !!name.trim()
  return (
    <>
      <label>
        或直接输入板块 / 主题名称
        <input
          value={name}
          maxLength={40}
          placeholder="例如：光伏板块、CPO板块、航天板块"
          disabled={busy}
          onChange={(e) => onName(e.target.value)}
        />
      </label>
      {useUniverse && (
        <label>
          历史时点（可留空）
          <input
            type="date"
            value={asOf}
            disabled={busy}
            onChange={(e) => onAsOf(e.target.value)}
          />
        </label>
      )}
      {useUniverse && (
        <p className={form.hint}>
          程序解析标准名、来源、纳入/排除成员和可用区间。当前快照只能等待之后完成的 K 线正向跟踪。
        </p>
      )}
    </>
  )
}
