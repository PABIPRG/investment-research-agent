import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import { DatePicker } from '../shared/DatePicker.js'
import { request, errorText } from '../shared/api.js'
import { ScheduleForm } from './ScheduleForm.js'
import { StrategyForm } from './StrategyForm.js'
import { SignalPolicyForm } from './SignalPolicyForm.js'
import { actionLabels, type Edit } from './model.js'
import css from '../Business.module.css'
import form from '../Form.module.css'
import local from './Strategy.module.css'
export function CommandDialog({
  edit,
  close,
  done,
}: {
  edit: Edit
  close: () => void
  done: (result: any) => void
}) {
  const [preview, setPreview] = useState<any>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const hasForm =
    !edit.payload && ['create', 'backtest', 'schedule', 'signal_policy'].includes(edit.action)
  const summary = useRef<HTMLParagraphElement>(null)
  const lastField = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (preview) summary.current?.focus()
    else lastField.current?.focus()
  }, [preview])
  const prepare = async (payload: any) => {
    setBusy(true)
    setError('')
    try {
      setPreview(
        await request('strategy-command', {
          operation: 'prepare',
          request_key: crypto.randomUUID(),
          action: edit.action,
          payload,
        }),
      )
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const prepareCommand = () => {
    if (edit.payload) void prepare(edit.payload)
    else if (!hasForm)
      void prepare({
        ...(edit.strategy
          ? { strategy_id: edit.strategy.id, revision: edit.strategy.revision }
          : { scope: 'pool', state_version: edit.poolVersion }),
        ...(edit.token ? { preview_token: edit.token } : {}),
      })
  }
  useEffect(prepareCommand, [])
  const policy = edit.strategy?.execution_policy
  const autoApply =
    edit.action === 'evolve' &&
    policy?.evolution_notifications === true &&
    policy.auto_apply_evolution === true
  const commit = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await request('strategy-command', {
        operation: 'commit',
        preview_id: preview.preview_id,
        request_key: preview.request_key,
      })
      done(r)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  return (
    <DetailPanel compact deferReminders title={actionLabels[edit.action]} close={close}>
      {error && (
        <p ref={revealDialogAlert} className={form.error} role="alert">
          {error}
        </p>
      )}
      {error && !preview && edit.action === 'evolve' && (
        <button disabled={busy} onClick={prepareCommand}>
          重新预览
        </button>
      )}
      {/* 预览只隐藏表单，保留组件状态、未受控字段和用户刚编辑的位置。 */}
      {hasForm && (
        <div
          hidden={!!preview}
          onFocusCapture={(e) => {
            if (e.target.matches('input, textarea, [aria-haspopup], [role="combobox"]'))
              lastField.current = e.target
          }}
          onSubmitCapture={(e) => {
            if (!lastField.current?.isConnected || lastField.current.matches(':disabled'))
              lastField.current = e.currentTarget.querySelector(
                'input:enabled:not([aria-hidden]), textarea:enabled, button[aria-haspopup]:enabled',
              )
          }}
        >
          {edit.action === 'schedule' && edit.schedule && (
            <ScheduleForm
              initial={edit.schedule}
              strategies={edit.strategies || []}
              busy={busy}
              submit={(p) => void prepare(p)}
            />
          )}
          {edit.action === 'create' && <StrategyForm submit={(p) => void prepare(p)} busy={busy} />}
          {edit.action === 'backtest' && (
            <form
              className={form.form}
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                void prepare({
                  strategy_id: edit.strategy!.id,
                  revision: edit.strategy!.revision,
                  start_date: data.get('start'),
                  end_date: data.get('end'),
                  ...(edit.strategy?.definition_version === 2
                    ? {
                        costs: {
                          commission_bps: Number(data.get('commission')),
                          slippage_bps: Number(data.get('slippage')),
                          sell_tax_bps: Number(data.get('tax')),
                        },
                      }
                    : {}),
                })
              }}
            >
              <p>
                <strong>{edit.strategy?.name}</strong> · 样本内/外 70 / 30
              </p>
              <label>
                开始日期
                <DatePicker
                  name="start"
                  required
                  defaultValue={new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10)}
                  disabled={busy}
                />
              </label>
              <label>
                结束日期
                <DatePicker
                  name="end"
                  max={yesterday}
                  required
                  defaultValue={yesterday}
                  disabled={busy}
                />
              </label>
              {edit.strategy?.definition_version === 2 && (
                <div className={form.grid}>
                  {[
                    [
                      'commission',
                      '单边佣金（bps）',
                      edit.strategy?.backtest?.costs?.commission_bps ?? 5,
                    ],
                    [
                      'slippage',
                      '单边滑点（bps）',
                      edit.strategy?.backtest?.costs?.slippage_bps ?? 0,
                    ],
                    ['tax', '卖出税假设（bps）', edit.strategy?.backtest?.costs?.sell_tax_bps ?? 0],
                  ].map(([id, label, value]) => (
                    <label key={id}>
                      {label}
                      <input
                        name={String(id)}
                        type="number"
                        min="0"
                        max="100"
                        step="any"
                        required
                        defaultValue={value}
                        disabled={busy}
                      />
                    </label>
                  ))}
                </div>
              )}
              <p className={css.note}>
                40–1095个自然日。费用为研究假设；同标的买入持有使用相同费率，另列0/5/10bps。未完整模拟撮合、T+1及涨跌停。
              </p>
              <div className={form.actions}>
                <button data-variant="primary" type="submit" disabled={busy}>
                  预览回测范围
                </button>
              </div>
            </form>
          )}
          {edit.action === 'signal_policy' && edit.strategy && (
            <SignalPolicyForm
              strategy={edit.strategy}
              busy={busy}
              submit={(payload) => void prepare(payload)}
            />
          )}
        </div>
      )}
      {preview && (
        <div className={local.previewConfirm}>
          <p ref={summary} tabIndex={-1} className={local.previewSummary}>
            {preview.summary}
            {autoApply && (
              <strong className={local.autoApplyNotice}>
                已开启自动应用。确认评估后，符合条件的新调整会自动生效。
              </strong>
            )}
          </p>
          <div className={local.previewActions}>
            <button data-variant="primary" disabled={busy} onClick={() => void commit()}>
              确认执行
            </button>
            {hasForm && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setPreview(undefined)
                  setError('')
                }}
              >
                返回修改
              </button>
            )}
            <button disabled={busy} onClick={close}>
              暂不执行
            </button>
          </div>
        </div>
      )}
      {busy && (
        <p className={local.busyStatus} role="status">
          {preview ? '正在执行。可以关闭后从运行记录查看进度。' : '正在准备预览…'}
        </p>
      )}
    </DetailPanel>
  )
}
