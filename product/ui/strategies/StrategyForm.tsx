import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { useState } from 'react'
import { SecurityPicker } from '../investment/SecurityPicker.js'
import type { Security } from '../investment/types.js'
import {
  buildComposableRule,
  defaults,
  paramLabels,
  ruleLabels,
  type ComposableDraft,
} from './model.js'
import { ComposableFields } from './ComposableFields.js'
import form from '../Form.module.css'
export function StrategyForm({ submit, busy }: { submit: (payload: any) => void; busy: boolean }) {
  const [security, setSecurity] = useState<Security>(),
    [kind, setKind] = useState('ma_cross'),
    [params, setParams] = useState(defaults.ma_cross),
    [composableSecurities, setComposableSecurities] = useState<Security[]>([]),
    [universeName, setUniverseName] = useState(''),
    [universeAsOf, setUniverseAsOf] = useState(''),
    [composable, setComposable] = useState<ComposableDraft>({
      timeframe: '1d',
      match: 'all',
      conditions: [
        { field: 'volume', comparison: 'gt', lookback: 1, percent: 100 },
        { field: 'close', comparison: 'gte', lookback: 1, percent: 3 },
      ],
      targetEnabled: true,
      targetPercent: 10,
      floorEnabled: true,
      floorPercent: 5,
      timeEnabled: true,
      maxBars: 30,
      commissionBps: 0,
      sellTaxBps: 0,
      slippageBps: 0,
    })
  const composed = kind === 'composable'
  const useUniverse = composed && !!universeName.trim()
  const chosen = composed ? composableSecurities : security ? [security] : []
  const chooseSecurity = (value?: Security) => {
    setSecurity(value)
    if (composed && value) setUniverseName('')
    if (composed && value && !composableSecurities.some((item) => item.code === value.code))
      setComposableSecurities([...composableSecurities, value])
  }
  return (
    <form
      className={form.form}
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        if (chosen.length || useUniverse) {
          const structured = composed ? buildComposableRule(composable) : undefined
          submit({
            name: data.get('name'),
            kind,
            params: structured?.params ?? params,
            ...(structured ? { rule: structured.rule } : {}),
            ...(useUniverse
              ? {
                  universe: {
                    name: universeName.trim(),
                    ...(universeAsOf ? { as_of: universeAsOf } : {}),
                  },
                }
              : { securities: chosen.map(({ code, name }) => ({ code, name })) }),
            rationale: data.get('rationale'),
            direction: data.get('direction'),
          })
        }
      }}
    >
      <FieldGroup title="研究对象">
        <label>
          策略名称
          <input
            name="name"
            required
            maxLength={100}
            placeholder="例如：贵州茅台均线观察"
            disabled={busy}
          />
        </label>
        <SecurityPicker value={security} onChange={chooseSecurity} disabled={busy} />
        {composed && (
          <>
            <label>
              或直接输入板块 / 主题名称
              <input
                value={universeName}
                maxLength={40}
                placeholder="例如：光伏板块、CPO板块、航天板块"
                disabled={busy}
                onChange={(e) => {
                  setUniverseName(e.target.value)
                  if (e.target.value.trim()) {
                    setComposableSecurities([])
                    setSecurity(undefined)
                  }
                }}
              />
            </label>
            {useUniverse && (
              <label>
                历史时点（可留空）
                <input
                  type="date"
                  value={universeAsOf}
                  disabled={busy}
                  onChange={(e) => setUniverseAsOf(e.target.value)}
                />
              </label>
            )}
            <p className={form.hint}>
              填日期时由程序查找官方历史样本；不填时读取当前完整名单。当前名单只能等待之后完成的 K
              线做正向影子，不能回填历史回测；预览会列出标准名、来源、纳入/排除数量和可用边界。
            </p>
            <p className={form.hint}>
              可连续选择多只证券，已选 {composableSecurities.length}{' '}
              只。板块名单须先核验，当前名单不能冒充历史时点成分。
            </p>
            {composableSecurities.map((item) => (
              <button
                type="button"
                key={item.code}
                disabled={busy}
                onClick={() =>
                  setComposableSecurities(composableSecurities.filter((x) => x.code !== item.code))
                }
              >
                {item.name}（{item.code}）×
              </button>
            ))}
          </>
        )}
      </FieldGroup>
      <FieldGroup title="验证设定">
        <div className={form.grid}>
          <label>
            验证规则
            <Select
              value={kind}
              disabled={busy}
              onChange={(e) => {
                setKind(e.target.value)
                setParams(defaults[e.target.value])
              }}
            >
              {Object.entries(ruleLabels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </label>
          <label>
            研究方向
            <Select name="direction" disabled={busy}>
              <option>利好</option>
              <option>利空</option>
              <option>其他</option>
            </Select>
          </label>
        </div>
        {!composed && (
          <div className={form.grid}>
            {Object.keys(params).map((key) => (
              <label key={key}>
                {paramLabels[key]}
                <input
                  type="number"
                  step="any"
                  required
                  value={params[key]}
                  disabled={busy}
                  onChange={(e) => setParams({ ...params, [key]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
        )}
        <label>
          研究假设
          <textarea
            name="rationale"
            required
            maxLength={1000}
            disabled={busy}
            placeholder="希望用什么规则验证什么判断？"
          />
        </label>
        <p className={form.hint}>仅验证做多策略，不执行真实交易。</p>
      </FieldGroup>
      {composed && <ComposableFields value={composable} onChange={setComposable} busy={busy} />}
      <div className={form.actions}>
        <button
          data-variant="primary"
          disabled={
            busy ||
            (!chosen.length && !useUniverse) ||
            (composed &&
              !composable.targetEnabled &&
              !composable.floorEnabled &&
              !composable.timeEnabled)
          }
          type="submit"
        >
          {busy ? '正在准备预览…' : '预览策略'}
        </button>
      </div>
    </form>
  )
}
