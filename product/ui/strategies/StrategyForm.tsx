import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { useState } from 'react'
import type { Security } from '../investment/types.js'
import { defaults, paramLabels, ruleLabels } from './model.js'
import { MultiSecurityPicker } from './MultiSecurityPicker.js'
import form from '../Form.module.css'
import local from './Strategy.module.css'
export function StrategyForm({ submit, busy }: { submit: (payload: any) => void; busy: boolean }) {
  const [securities, setSecurities] = useState<Security[]>([]),
    [poolEnabled, setPoolEnabled] = useState(false),
    [pool, setPool] = useState({
      top_n: 3,
      rebalance_days: 5,
      ranking_days: 20,
      weighting: 'equal' as const,
    }),
    [kind, setKind] = useState('ma_cross'),
    [params, setParams] = useState(defaults.ma_cross)
  const maximum = poolEnabled ? 20 : 3
  const ready =
    securities.length >= (poolEnabled ? 2 : 1) &&
    (!poolEnabled ||
      (pool.top_n <= securities.length &&
        securities.every((s) => s.kind !== 'fund' && s.kind !== 'index')))
  const updateSecurities = (next: Security[]) => {
    setSecurities(next)
    if (poolEnabled)
      setPool((current) => ({
        ...current,
        top_n: Math.min(current.top_n, Math.max(1, next.length)),
      }))
  }
  return (
    <form
      className={form.form}
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        if (ready)
          submit({
            name: data.get('name'),
            kind,
            params,
            securities: securities.map(
              ({ code, name, entity_id, instrument_key, identity_version }) => ({
                code,
                name,
                ...(instrument_key && entity_id && identity_version
                  ? { security: { entity_id, instrument_key, identity_version } }
                  : {}),
              }),
            ),
            ...(poolEnabled ? { asset_pool: pool } : {}),
            rationale: data.get('rationale'),
            direction: data.get('direction'),
            paper_trade: data.get('paper_trade') === 'on',
            signal_notifications: data.get('signal_notifications') === 'on',
            evolution_notifications: data.get('evolution_notifications') === 'on',
            auto_apply_evolution: data.get('auto_apply_evolution') === 'on',
          })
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
        <label className={form.choice}>
          <input
            type="checkbox"
            checked={poolEnabled}
            disabled={busy}
            onChange={(event) => {
              const enabled = event.target.checked
              setPoolEnabled(enabled)
              if (!enabled) setSecurities((current) => current.slice(0, 3))
            }}
          />
          启用动态资产池：定期按规则和动量排名换股，等权持有前 N 只
        </label>
        {poolEnabled && securities.some((s) => s.kind === 'fund' || s.kind === 'index') && (
          <p role="alert">动态资产池仅支持沪深 A 股，请移除基金或切回固定篮子。</p>
        )}
        <MultiSecurityPicker
          value={securities}
          onChange={updateSecurities}
          maximum={maximum}
          stocksOnly={poolEnabled}
          disabled={busy}
        />
        {poolEnabled && (
          <div className={form.grid}>
            <label>
              最多持仓数
              <input
                type="number"
                min={1}
                max={Math.min(10, Math.max(1, securities.length))}
                required
                value={pool.top_n}
                disabled={busy}
                onChange={(event) => setPool({ ...pool, top_n: Number(event.target.value) })}
              />
            </label>
            <label>
              换股间隔（交易日）
              <input
                type="number"
                min={1}
                max={60}
                required
                value={pool.rebalance_days}
                disabled={busy}
                onChange={(event) =>
                  setPool({ ...pool, rebalance_days: Number(event.target.value) })
                }
              />
            </label>
            <label>
              动量排名窗口（交易日）
              <input
                type="number"
                min={2}
                max={120}
                required
                value={pool.ranking_days}
                disabled={busy}
                onChange={(event) => setPool({ ...pool, ranking_days: Number(event.target.value) })}
              />
            </label>
            <label>
              资金权重
              <input value="等权" disabled readOnly />
            </label>
          </div>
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
        <div className={local.choiceBox}>
          <div className={local.choiceGrid}>
            <label className={form.choice}>
              <input name="paper_trade" type="checkbox" defaultChecked disabled={busy} />
              <span>自动更新策略研究持仓</span>
            </label>
            <label className={form.choice}>
              <input name="signal_notifications" type="checkbox" defaultChecked disabled={busy} />
              <span>买卖信号按当前提醒渠道通知</span>
            </label>
            <label className={form.choice}>
              <input
                name="evolution_notifications"
                type="checkbox"
                defaultChecked
                disabled={busy}
              />
              <span>自进化结果保留为应用内通知</span>
            </label>
            <label className={form.choice}>
              <input name="auto_apply_evolution" type="checkbox" defaultChecked disabled={busy} />
              <span>自动应用自进化结果</span>
            </label>
          </div>
          <p className={form.hint}>
            新策略默认在生成自进化结果后自动升级、降级、退休或衍生候选。自进化通知只在应用内保留，不发送企微、Server
            酱或邮件；策略买卖信号仍按已启用渠道发送。只修改策略研究状态，不修改真实持仓或券商账户。
          </p>
        </div>
      </FieldGroup>
      <div className={form.actions}>
        <button data-variant="primary" disabled={busy || !ready} type="submit">
          {busy ? '正在准备预览…' : '预览策略'}
        </button>
      </div>
    </form>
  )
}
