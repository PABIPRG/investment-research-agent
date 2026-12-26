import { Select } from '../shared/Select.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState, type ReactNode } from 'react'
import {
  fallbacks,
  kinds,
  routeRef,
  strategyBindingNotice,
  watchDependency,
  type Binding,
  type Target,
  type Need,
  type RouteRef,
} from '../../source-agreements.js'
import {
  initial,
  selected,
  optionId,
  options,
  purpose,
  reasonText,
  routeName,
} from './agreement-model.js'
import { rightLabels } from './ScopeDialog.js'
import { reasonLabels } from './model.js'
import css from './Agreements.module.css'

export function BoundTo({ bindings }: { bindings: Partial<Need>[] }) {
  return (
    <>
      {bindings.map(
        (n) =>
          n.primary && (
            <div key={n.key} className={css.subtle}>
              {bindings.length > 1 &&
                n.capability &&
                n.market &&
                purpose({ ...n, market: n.market, capability: n.capability }) + ' · '}
              主用 {routeName(n.primary)}
              {n.backup && (
                <>
                  ，{reasonText(n.fallback_on)}时用 {routeName(n.backup)}
                </>
              )}
            </div>
          ),
      )}
    </>
  )
}
export function TargetName({ target: t }: { target: Target }) {
  return (
    <div>
      <div className={css.kicker}>
        {kinds[t.kind]}
        {t.detail.subject && <> · {t.detail.subject}</>}
        {t.detail.daily_time && <> · {t.detail.daily_time}</>}
        {t.detail.shadow && <span className={css.warning}> · 含模拟跟踪</span>}
        {t.state === 'paused' && <> · 已暂停</>}
      </div>
      <strong>{t.name}</strong>
    </div>
  )
}

function SelectRoute({
  need: n,
  omit,
  label,
  value,
  other,
  update,
}: {
  need: Need
  omit?: string
  label: string
  value?: RouteRef
  other?: RouteRef
  update: (r?: RouteRef) => void
}) {
  const rows = options(n, omit)
  return (
    <label className={css.picker}>
      {label}
      <Select
        appearance="setting"
        aria-label={label}
        value={optionId(value)}
        onChange={(e) => {
          const next = rows.find((o) => optionId(o) === e.target.value)
          update(next ? routeRef(next) : undefined)
        }}
      >
        <option value="">
          {label === '备用' ? '不使用备源' : n.required ? '请选择主用来源' : '不取这项补充资料'}
        </option>
        {rows.map((o) => (
          <option
            value={optionId(o)}
            key={optionId(o)}
            disabled={!o.available || o.connection_id === other?.connection_id}
          >
            {routeName(o)}
            {!o.available
              ? '（' + (reasonLabels[o.reason] ?? '暂不可用') + '）'
              : o.preferred
                ? '（当前偏好）'
                : ''}
          </option>
        ))}
      </Select>
    </label>
  )
}

export function BindingEditor({
  target: t,
  omit,
  current,
  cancel,
  save,
  frame,
  busy = false,
  direct = false,
  configure,
}: {
  target: Target
  omit?: string
  current?: Binding[]
  cancel: () => void
  save: (rows: Binding[]) => void
  busy?: boolean
  direct?: boolean
  configure?: () => void
  frame?: (body: ReactNode, footer: ReactNode) => ReactNode
}) {
  const [draft, setDraft] = useState(() => initial(t, omit, current))
  const ready = selected(t, draft, omit)
  const body = (
    <fieldset className={css.contents} disabled={busy}>
      <TargetName target={t} />
      <p className={css.subtle}>
        {t.kind === 'strategy'
          ? strategyBindingNotice(t.detail)
          : t.detail.requires_low_quote
            ? watchDependency
            : '改约后会撤销旧执行和待发提醒，之后只使用这里确认的来源。'}
        {t.state === 'paused' && '保存后仍保持暂停。'}
      </p>
      <details className={css.explain}>
        <summary>需要哪些使用权限</summary>
        <p>
          {t.actions.map((k) => rightLabels[k as keyof typeof rightLabels] ?? k).join('、')}
          。发送提醒时还会核对通知权限。
        </p>
      </details>
      {t.needs.map((n) => {
        const row = draft[n.key] ?? {}
        const change = (next: Partial<Binding>) =>
          setDraft({ ...draft, [n.key]: { ...row, ...next } })
        const reasons = row.fallback_on ?? []
        const available = options(n, omit).filter((o) => o.available)
        return (
          <div key={n.key} className={css.row}>
            <strong>
              {purpose(n)} · {n.required ? '必需' : '补充'}
            </strong>
            <BoundTo bindings={[n]} />
            <div className={css.line}>
              <SelectRoute
                need={n}
                omit={omit}
                label="主用"
                value={row.primary}
                update={(primary) =>
                  change({
                    primary,
                    ...(!primary || primary.connection_id === row.backup?.connection_id
                      ? { backup: undefined, fallback_on: [] }
                      : {}),
                  })
                }
              />
              {row.primary && (
                <SelectRoute
                  need={n}
                  omit={omit}
                  label="备用"
                  value={row.backup}
                  other={row.primary}
                  update={(backup) =>
                    change({ backup, fallback_on: backup && row.backup ? reasons : [] })
                  }
                />
              )}
            </div>
            {!available.length && (
              <p className={css.warning}>
                没有合格连接。请检查启用状态、使用范围和凭据。
                {configure && <button onClick={configure}>配置资料源</button>}
              </p>
            )}
            {row.backup && (
              <fieldset className={css.reasons}>
                <legend>什么情况下可以切换到备源</legend>
                {Object.entries(fallbacks).map(([key, label]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={reasons.includes(key)}
                      onChange={(e) =>
                        change({
                          fallback_on: e.target.checked
                            ? [...reasons, key]
                            : reasons.filter((k) => k !== key),
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
                {!reasons.length && <span className={css.warning}>至少选择一项</span>}
              </fieldset>
            )}
          </div>
        )
      })}
      {!t.needs.length && <p className={css.warning}>暂时无法核实需要的资料，请先核对任务范围。</p>}
    </fieldset>
  )
  const actions = (
    <div className={css.footer}>
      <Button variant="ghost" disabled={busy} onClick={cancel}>
        {direct ? '取消' : '返回'}
      </Button>
      <Button
        variant={omit ? 'outline' : 'primary'}
        disabled={busy || !ready}
        onClick={() => ready && save(ready)}
      >
        {omit ? (t.detail.shadow ? '确认暂停模拟并改用所选来源' : '采用这份选择') : '核对约定'}
      </Button>
    </div>
  )
  return frame ? (
    frame(body, actions)
  ) : (
    <div className={css.stack}>
      {body}
      {actions}
    </div>
  )
}

export function AgreementList({
  list,
  choose,
}: {
  list: Target[]
  choose: (target: Target) => void
}) {
  return (
    <>
      <p className={css.subtle}>
        默认来源只影响新选择。已确认的任务继续使用原约定，执行前会检查当前权限。
      </p>
      {!list.length && <p>没有需要选择来源的任务。</p>}
      <ul className={css.list}>
        {list.map((t) => (
          <li key={t.key} className={css.row}>
            <div className={css.line}>
              <div className={css.grow}>
                <TargetName target={t} />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  choose(t)
                }}
              >
                {t.status === 'waiting_for_binding' ? '选择资料源' : '修改约定'}
              </Button>
            </div>
            <span className={t.status === 'ready' ? css.subtle : css.warning}>
              {t.status === 'ready'
                ? '已确认 · 第 ' + t.agreement_version + ' 版'
                : t.status === 'blocked'
                  ? '约定的来源不可用'
                  : '等待绑定'}
            </span>
            <BoundTo bindings={t.needs} />
          </li>
        ))}
      </ul>
    </>
  )
}
