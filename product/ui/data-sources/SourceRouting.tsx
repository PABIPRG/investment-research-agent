import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState } from 'react'
import { Select } from '../shared/Select.js'
import type { Connection, Route } from './model.js'
import type { Action } from './SourceCoverage.js'
import css from './DataPlane.module.css'

export function Routing({
  market,
  capability,
  options,
  route,
  busy,
  command,
}: {
  market: string
  capability: string
  options: Connection[]
  route?: Route
  busy: boolean
  command: Action
}) {
  const [mode, setMode] = useState(route?.mode ?? 'auto')
  const [ids, setIds] = useState(
    route?.connections.filter((id) => options.some((c) => c.connection_id === id)) ?? [],
  )
  const selected = mode === 'auto' ? [] : ids
  const changed =
    mode !== (route?.mode ?? 'auto') || selected.join(',') !== (route?.connections ?? []).join(',')
  return (
    <div className={css.routing}>
      <div className={css.filters}>
        <label>
          取数偏好
          <Select
            appearance="setting"
            aria-label="取数偏好"
            value={mode}
            disabled={busy}
            onChange={(e) => setMode(e.target.value as Route['mode'])}
          >
            <option value="auto">自动按优先级</option>
            <option value="prefer">优先使用所选连接</option>
            <option value="only">只用所选连接</option>
          </Select>
        </label>
        {changed && (
          <Button
            variant="primary"
            size="sm"
            disabled={busy || (mode !== 'auto' && !ids.length)}
            onClick={() =>
              void command(
                {
                  action: 'route',
                  market,
                  capability,
                  mode,
                  connections: selected,
                  expected_revision: route?.revision ?? 0,
                },
                '偏好已保存，下一次查询生效。',
              )
            }
          >
            保存偏好
          </Button>
        )}
      </div>
      {mode === 'auto' && (
        <p className={css.note}>按连接的优先级依次尝试。已有委托仍按约定的来源执行。</p>
      )}
      {mode !== 'auto' && (
        <>
          <p className={css.note}>
            {mode === 'only'
              ? '只按勾选顺序查询。都不可用时将显示缺口。'
              : '先按勾选顺序查询，再尝试其他符合条件的连接。'}
          </p>
          <div className={css.choices}>
            {options.map((c) => (
              <label key={c.connection_id}>
                <input
                  type="checkbox"
                  checked={ids.includes(c.connection_id)}
                  disabled={busy}
                  onChange={(event) =>
                    setIds(
                      event.target.checked
                        ? [...ids, c.connection_id]
                        : ids.filter((id) => id !== c.connection_id),
                    )
                  }
                />
                {ids.includes(c.connection_id) && ids.indexOf(c.connection_id) + 1 + '. '}
                {c.display_name}
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
