export { rightLabels } from '../../source-agreements.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DatePicker } from '../shared/DatePicker.js'
import scopeCss from './Scope.module.css'
import { useId, useRef, useState } from 'react'
import { ScopePermissions } from './ScopePermissions.js'
import { ScopeList } from './ScopeList.js'
import { changedScope, type ScopeSelection } from './scope-editor.js'
import { DetailPanel } from '../DetailPanel.js'
import {
  forConnection,
  targetLabel,
  reasonLabels,
  type Connection,
  type Coverage,
  type Scope,
} from './model.js'
import { type Editor, useSubmit } from './ConnectionDialogs.js'
import { usePreserveDraft, type ScopeDraft } from './useSettingsResize.js'
import css from './DataPlane.module.css'

const dateText = (epoch?: number) =>
  epoch ? new Date(epoch * 1000 + 28800000).toISOString().slice(0, 10) : ''

export function ScopeDialog(
  props: Editor & {
    account: Connection
    selected?: Coverage
    inSettings?: boolean
    draft?: ScopeDraft
  },
) {
  const c = props.account
  const existing = c.scope
  const previous = props.draft
  const [{ target, batch }, select] = useState<ScopeSelection>({
    target: previous?.target ?? props.selected?.sample_id ?? '',
    batch: previous?.batch,
  })
  const [draft, setDraft] = useState<Scope>(
    previous ? { ...existing, rights: previous.rights, rules: previous.rules } : existing,
  )
  const originalDate = dateText(existing.expires_at ? existing.expires_at - 1 : undefined)
  const [expires, setExpires] = useState(previous?.expires ?? originalDate)
  const [maxDays, setMaxDays] = useState(previous?.maxDays ?? String(existing.max_days ?? ''))
  const advanced = useRef<HTMLDetailsElement>(null)
  // A user cancellation followed immediately by a resize must not restore
  // the just-discarded selection in the replacement DSH settings page.
  const dismissed = useRef(false)
  const close = () => {
    dismissed.current = true
    props.close()
  }
  const { busy, error, submit } = useSubmit({ ...props, close })
  // The native toggle event can arrive after DSH swaps the settings layout.
  // Read the disclosure itself while it is still mounted.
  usePreserveDraft(() =>
    props.inSettings && !dismissed.current && !busy && !error
      ? {
          id: c.connection_id,
          revision: c.revision,
          scopeRevision: c.scope_revision,
          draft: {
            target,
            batch,
            expires,
            maxDays,
            expanded: advanced.current?.open ?? false,
            rights: draft.rights,
            rules: draft.rules,
          },
        }
      : undefined,
  )
  const selected = c.coverage.find((t) => t.sample_id === target)
  const concrete = batch
    ? c.coverage.filter((t) => batch.includes(t.sample_id))
    : selected
      ? [selected]
      : []
  const targets = !target && !batch ? ['default' as const] : concrete
  const pending = new Set(
    c.coverage.filter((t) => changedScope(existing, draft, t)).map((t) => t.sample_id),
  )
  if (changedScope(existing, draft, 'default')) pending.add('')
  const limitsChanged = expires !== originalDate || maxDays !== String(existing.max_days ?? '')
  const summary = [pending.size > 0 && pending.size + ' 个范围', limitsChanged && '连接限制']
    .filter(Boolean)
    .join('、')
  const canSave = !busy && (!!summary || c.scope_status !== 'active')
  const formId = useId()
  const status = !c.configured
    ? '尚未配置凭据'
    : !c.enabled
      ? '连接已停用'
      : c.scope_status !== 'active'
        ? (reasonLabels[c.scope_status] ?? '连接权限待核对')
        : selected && !selected.upstream_enabled && !batch
          ? '实际来源已停用'
          : ''
  const submitScope = () => {
    const scope = { ...draft }
    if (maxDays) scope.max_days = Number(maxDays)
    else delete scope.max_days
    if (expires !== originalDate) {
      if (expires) scope.expires_at = Date.parse(expires + 'T00:00:00+08:00') / 1000 + 86400
      else delete scope.expires_at
    }
    void submit(forConnection(c, { scope }), '已保存使用范围，后续请求将重新检查。')
  }
  return (
    <DetailPanel
      title={'使用范围 · ' + c.display_name}
      close={close}
      compact={!props.inSettings}
      stableHeight={props.inSettings}
      footer={
        <>
          {error && (
            <p className={css.warn} role="alert">
              {error}
            </p>
          )}
          <div className={css.dialogActions}>
            <span className={scopeCss.pending} role="status">
              {summary && summary + '待保存'}
            </span>
            <Button variant="ghost" type="button" onClick={close} disabled={busy}>
              取消
            </Button>
            <Button variant="primary" type="submit" form={formId} disabled={!canSave}>
              {busy ? '正在保存…' : '保存使用范围'}
            </Button>
          </div>
        </>
      }
    >
      <form
        id={formId}
        className={props.inSettings ? scopeCss.layout : undefined}
        onSubmit={(event) => {
          event.preventDefault()
          if (canSave) submitScope()
        }}
      >
        {props.inSettings && (
          <ScopeList coverage={c.coverage} {...{ draft, pending, busy, target, batch, select }} />
        )}
        <div className={scopeCss.editor}>
          <h3 className={scopeCss.context}>
            {batch
              ? batch.length
                ? '批量设置 · 已选 ' + batch.length + ' 个范围'
                : '请勾选要一起设置的范围'
              : selected
                ? targetLabel(selected)
                : '沪深默认范围'}
          </h3>
          <p className={css.note}>
            {batch
              ? '只更新勾选范围内你改过的权限。跟随默认时，各市场的实际权限可能不同。'
              : !selected
                ? '仅用于沪深。北交所和港股各自设置。'
                : selected.market === 'CN'
                  ? '跟随默认时沿用沪深设置。沪深已禁止的用途在这里也不能开启。'
                  : '跟随该来源在本市场的默认设置。未获允许的用途暂不使用，沪深设置不影响这里。'}
          </p>
          {status && <p className={css.warn}>{status}。下方仅显示已保存的权限。</p>}
          <ScopePermissions
            account={c}
            {...{ targets, draft, setDraft, busy, advanced }}
            expanded={previous?.expanded}
          />
          <h3 className={scopeCss.title}>连接限制 · 适用于全部范围</h3>
          <div className={css.columns}>
            <label className={css.field}>
              最多查询自然日
              <input
                type="number"
                min="1"
                value={maxDays}
                disabled={busy}
                placeholder="未设上限"
                onChange={(e) => setMaxDays(e.target.value)}
              />
            </label>
            <label className={css.field}>
              有效至（北京时间）
              <DatePicker
                value={expires}
                disabled={busy}
                onChange={setExpires}
                placeholder="未设到期日"
              />
            </label>
          </div>
          <p className={css.note}>
            按到期日当天结束计算。有期限或接收方限制的资料不会进入对话历史。
          </p>
        </div>
      </form>
    </DetailPanel>
  )
}
