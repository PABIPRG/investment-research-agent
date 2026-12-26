import { backtestRange } from './backtest-range.js'
import { DirectorySetupBoundary } from '../data-sources/DirectorySettings.js'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DetailPanel, revealDialogAlert } from '../DetailPanel.js'
import { DatePicker } from '../shared/DatePicker.js'
import { StrategyConfirmation, confirmationLabel } from './StrategyConfirmation.js'
import { request, errorText, ApiError } from '../shared/api.js'
import { ScheduleForm } from './ScheduleForm.js'
import { StrategyForm } from './StrategyForm.js'
import { SignalPolicyForm } from './SignalPolicyForm.js'
import { actionLabels, type Edit } from './model.js'
import css from '../Business.module.css'
import form from '../Form.module.css'
import local from './StrategyConfirmation.module.css'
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
  const summary = useRef<HTMLDivElement>(null)
  const lastField = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (preview) summary.current?.focus()
    else lastField.current?.focus()
  }, [preview])
  const prepare = async (payload: any) => {
    setBusy(true)
    setError('')
    try {
      const response = await request<{ summary: string }>('strategy-command', {
        operation: 'prepare',
        request_key: crypto.randomUUID(),
        action: edit.action,
        payload,
      })
      setPreview({ ...response, proposed: payload })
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
  const commit = async (bindSources = true) => {
    setBusy(true)
    setError('')
    try {
      const r = await request('strategy-command', {
        operation: 'commit',
        preview_id: preview.preview_id,
        request_key: preview.request_key,
        ...(edit.action === 'create' && preview.source_plan?.grants?.length
          ? { bind_sources: bindSources }
          : {}),
      })
      done(r)
    } catch (e) {
      setError(
        e instanceof ApiError && e.status < 500
          ? errorText(e)
          : '暂时无法确认操作结果。请先关闭窗口、刷新记录，核对结果后再决定是否重试。',
      )
    } finally {
      setBusy(false)
    }
  }
  const { start, end, max } = backtestRange(edit.strategy)
  return (
    <DetailPanel
      compact
      deferReminders
      title={
        edit.action === 'retire' && edit.strategy?.status === 'candidate'
          ? '停止验证'
          : actionLabels[edit.action]
      }
      close={close}
    >
      {error && (
        <p ref={revealDialogAlert} className={form.error} role="alert">
          {error}
        </p>
      )}
      {error && !preview && !hasForm && (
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
              backtestsOnly={edit.backtestsOnly}
              strategies={edit.strategies || []}
              busy={busy}
              submit={(p) => void prepare(p)}
            />
          )}
          {edit.action === 'create' && (
            <DirectorySetupBoundary>
              <StrategyForm submit={(p) => void prepare(p)} busy={busy} />
            </DirectorySetupBoundary>
          )}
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
                <strong>{edit.strategy?.name}</strong> · 用最后约 30% 的行情单独检验策略
              </p>
              <label>
                开始日期
                <DatePicker
                  name="start"
                  required
                  min={edit.strategy?.universe?.valid_from}
                  max={max}
                  defaultValue={start}
                  disabled={busy}
                />
              </label>
              <label>
                结束日期
                <DatePicker
                  name="end"
                  min={edit.strategy?.universe?.valid_from}
                  max={max}
                  required
                  defaultValue={end}
                  disabled={busy}
                />
              </label>
              {edit.strategy?.definition_version === 2 && (
                <div className={form.grid}>
                  {[
                    [
                      'commission',
                      '每次买卖的佣金（万分之几）',
                      edit.strategy?.backtest?.costs?.commission_bps ?? 5,
                    ],
                    [
                      'slippage',
                      '每次成交的滑点（万分之几）',
                      edit.strategy?.backtest?.costs?.slippage_bps ?? 0,
                    ],
                    [
                      'tax',
                      '卖出时的税费（万分之几）',
                      edit.strategy?.backtest?.costs?.sell_tax_bps ?? 0,
                    ],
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
                可选择 40 至 1095 个自然日。
                {edit.strategy?.kind === 'composable'
                  ? edit.strategy.universe
                    ? ` 名单有效期为 ${edit.strategy.universe.valid_from} 至 ${edit.strategy.universe.valid_to}。费用按策略规则计算。`
                    : ' 按组合规则声明的 K 线周期、成交时点和费用参数计算。'
                  : edit.strategy?.definition_version === 2
                    ? '滑点是预期价格与成交价格的差额。这里填 5，表示每成交 1 万元估算 5 元。对比一直持有的收益时也使用相同费率。'
                    : '这条策略回测时不扣除交易费用。'}
                回测无法完全模拟实际成交、T+1 和涨跌停限制。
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
          <div ref={summary} tabIndex={-1} className={local.previewSummary}>
            <StrategyConfirmation edit={edit} preview={preview} />
          </div>
          <div className={form.actions}>
            <button data-variant="primary" disabled={busy} onClick={() => void commit()}>
              {edit.action === 'create' && preview.source_plan?.grants?.length
                ? '保存并确认来源和权限'
                : confirmationLabel(edit, preview.starts_simulation)}
            </button>
            {edit.action === 'create' && preview.source_plan?.grants?.length ? (
              <button type="button" disabled={busy} onClick={() => void commit(false)}>
                仅保存策略
              </button>
            ) : null}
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
              {edit.action === 'apply' ? '先不调整' : '暂不执行'}
            </button>
          </div>
        </div>
      )}
      {busy && (
        <p className={local.busyStatus} role="status">
          {preview
            ? '正在处理。关闭窗口不会取消操作，可以在近期操作记录里查看结果。'
            : '正在准备操作说明…'}
        </p>
      )}
    </DetailPanel>
  )
}
