import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { useState } from 'react'
import { SecurityPicker } from '../investment/SecurityPicker.js'
import type { Security } from '../investment/types.js'
import { defaults, paramLabels, ruleLabels } from './model.js'
import form from '../Form.module.css'
export function StrategyForm({ submit, busy }: { submit: (payload: any) => void; busy: boolean }) {
  const [security, setSecurity] = useState<Security>(),
    [kind, setKind] = useState('ma_cross'),
    [params, setParams] = useState(defaults.ma_cross)
  return (
    <form
      className={form.form}
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        if (security)
          submit({
            name: data.get('name'),
            kind,
            params,
            securities: [{ code: security.code, name: security.name }],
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
        <SecurityPicker value={security} onChange={setSecurity} disabled={busy} />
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
        <label>
          <input name="paper_trade" type="checkbox" defaultChecked />
          自动更新策略研究持仓
        </label>
        <label>
          <input name="signal_notifications" type="checkbox" defaultChecked />
          买卖信号按当前提醒渠道通知
        </label>
        <label>
          <input name="evolution_notifications" type="checkbox" defaultChecked />
          自进化结果保留为应用内通知
        </label>
        <label>
          <input name="auto_apply_evolution" type="checkbox" defaultChecked />
          自动应用自进化结果
        </label>
        <p className={form.hint}>
          新策略默认在生成自进化结果后自动升级、降级、退休或衍生候选。自进化通知只在应用内保留，不发送企微、Server
          酱或邮件；策略买卖信号仍按已启用渠道发送。只修改策略研究状态，不修改真实持仓或券商账户。
        </p>
      </FieldGroup>
      <div className={form.actions}>
        <button data-variant="primary" disabled={busy || !security} type="submit">
          {busy ? '正在准备预览…' : '预览策略'}
        </button>
      </div>
    </form>
  )
}
