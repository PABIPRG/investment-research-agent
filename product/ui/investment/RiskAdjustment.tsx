import page from '../shared/Page.module.css'
import { useId, useState } from 'react'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { ApiError, errorText, request } from '../shared/api.js'
import form from '../Form.module.css'
import css from './RiskAdjustment.module.css'
import {
  adjustmentDefaults,
  toleranceLabel,
  toleranceOptions,
  validHorizon,
} from './risk-adjustment-model.js'
import { RiskAdjustmentPreview } from './RiskAdjustmentPreview.js'
import type { Facts, Preview } from './types.js'

export function RiskAdjustment({ facts }: { facts: Facts }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button disabled={!facts.risk_profile} onClick={() => setOpen(true)}>
        调整风险偏好
      </button>
      {open && <AdjustmentEditor facts={facts} close={() => setOpen(false)} />}
    </>
  )
}
function AdjustmentEditor({ facts, close }: { facts: Facts; close: () => void }) {
  const defaults = adjustmentDefaults(facts.risk_profile)
  const [risk, setRisk] = useState(defaults.risk)
  const [years, setYears] = useState(defaults.years)
  const [currentLabel, setCurrentLabel] = useState(facts.risk_profile?.label)
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false),
    [unknown, setUnknown] = useState(false),
    [error, setError] = useState('')
  const id = useId()
  const valid = validHorizon(years)
  const finish = () => {
    window.dispatchEvent(new Event('huohuo-investment-changed'))
    close()
  }
  const perform = async (action: 'preview' | 'commit' | 'inspect-preview') => {
    if (action === 'preview' && !valid) return
    setBusy(true)
    setError('')
    try {
      if (action === 'preview') {
        const next = await request<Preview>('investment-command', {
          action,
          command: 'risk_adjust',
          payload: { risk_tolerance: risk, horizon_years: Number(years) },
        })
        setPreview(next)
        setCurrentLabel(next.before.risk_profile?.label)
      } else if (action === 'commit') {
        await request('investment-command', {
          action,
          preview_id: preview!.preview_id,
          request_key: preview!.preview_id,
        })
        finish()
      } else {
        const r = await request<{ receipt?: { saved: boolean } }>('investment-command', {
          action,
          preview_id: preview!.preview_id,
        })
        if (r.receipt?.saved) finish()
        else {
          setUnknown(false)
          setError('尚未确认保存结果，请核对上方内容后重新确认或取消。')
        }
      }
    } catch (e) {
      setError(errorText(e))
      if (e instanceof ApiError && e.status === 409) {
        setPreview(undefined)
        setUnknown(false)
        setCurrentLabel(undefined)
        setError('偏好已更新，原输入已保留；请再次预览，核对最新生效档位。')
      } else if (action === 'commit') {
        setUnknown(true)
        setError('刚才的保存状态暂不确定，请先核对保存结果。')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <DetailPanel
      compact
      title={preview ? '确认风险偏好调整' : '调整风险偏好'}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className={form.form}>
        {error && (
          <p ref={revealDialogAlert} role="alert" className={form.error}>
            {error}
          </p>
        )}
        {preview ? (
          <RiskAdjustmentPreview
            before={preview.before}
            after={preview.after}
            risk={risk}
            years={years}
          />
        ) : (
          <>
            <div className={css.intro}>
              <strong>
                {currentLabel ? '当前生效：' + currentLabel : '当前偏好已更新，请重新预览核对'}
              </strong>
            </div>
            <FieldGroup title="你愿意接受多大的投资波动？">
              <fieldset className={css.choices} disabled={busy}>
                <legend className={css.note}>接受波动的意愿</legend>
                {toleranceOptions.map((option) => {
                  const selected = toleranceLabel(risk) === option.label
                  return (
                    <label key={option.value} className={css.choice} data-selected={selected}>
                      <input
                        type="radio"
                        name={id + '-risk'}
                        value={option.value}
                        checked={selected}
                        onChange={() => setRisk(option.value)}
                        aria-describedby={id + '-risk-' + option.value}
                      />
                      <strong>{option.label}</strong>
                      <span id={id + '-risk-' + option.value}>{option.description}</span>
                    </label>
                  )
                })}
              </fieldset>
            </FieldGroup>
            <FieldGroup title="这笔投资资金预计多久后要用？">
              <div className={css.horizon}>
                <label htmlFor={id + '-years'}>预计投资年数</label>
                <div className={css.yearField}>
                  <input
                    id={id + '-years'}
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="30"
                    step="1"
                    required
                    value={years}
                    placeholder="填写年数"
                    disabled={busy}
                    aria-describedby={id + '-years-hint'}
                    aria-invalid={!!years && !valid}
                    onChange={(event) => setYears(event.target.value)}
                  />
                  <span>年</span>
                </div>
                <div className={page.chips} role="group" aria-label="常用投资期限">
                  {[1, 3, 5, 10].map((value) => (
                    <button
                      key={value}
                      type="button"
                      disabled={busy}
                      aria-pressed={years === String(value)}
                      onClick={() => setYears(String(value))}
                    >
                      {value} 年
                    </button>
                  ))}
                </div>
                <small id={id + '-years-hint'}>
                  {years && !valid ? '请填写 1–30 之间的整数年。' : '1–30 年'}
                </small>
              </div>
            </FieldGroup>
          </>
        )}
        {!preview && !valid && <p className={css.note}>填写投资年数后，即可预览调整结果。</p>}
        <div className={form.actions}>
          <button
            data-variant="primary"
            disabled={busy || (!preview && !valid)}
            onClick={() =>
              void perform(preview ? (unknown ? 'inspect-preview' : 'commit') : 'preview')
            }
          >
            {busy
              ? '正在核对…'
              : preview
                ? unknown
                  ? '核对保存结果'
                  : '确认保存调整'
                : '预览调整结果'}
          </button>
          {preview && (
            <button disabled={busy || unknown} onClick={() => setPreview(undefined)}>
              返回修改
            </button>
          )}
          <button disabled={busy} onClick={close}>
            取消
          </button>
        </div>
      </div>
    </DetailPanel>
  )
}
