import { Select } from '../shared/Select.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState, useEffect } from 'react'
import {
  operations,
  consequence,
  decide,
  effects,
  type Affected,
  type Action,
  type Impact,
  type Choice,
} from '../../source-agreements.js'
import {
  candidates,
  eligible as match,
  purpose,
  routeName,
  type Selections,
} from './agreement-model.js'
import { BindingEditor, BoundTo, TargetName } from './SourceBinding.js'
import css from './Agreements.module.css'

import { History } from './ConnectionUsage.js'

function ObjectRow({
  item,
  choice,
  update,
  omit,
}: {
  item: Affected
  choice?: Choice
  update: (c?: Choice) => void
  omit: string
}) {
  const [revising, setRevising] = useState<Choice>()
  const [review, setReview] = useState<Action>()
  useEffect(() => {
    if (choice) {
      setReview(undefined)
      setRevising(undefined)
    }
  }, [choice])
  const select = (action?: Action) => {
    setRevising(undefined)
    update(undefined)
    if (!action) return setReview(undefined)
    if (item.confirmations[action] || action === 'rebind') return setReview(action)
    setReview(undefined)
    update(decide(item, action))
  }
  const state = review ?? choice?.action
  const activity = item.activity
  return (
    <li className={css.row} data-pending={choice ? undefined : 'true'}>
      <div className={css.line}>
        <details className={css.grow}>
          <summary>
            <TargetName target={item} />
          </summary>
          <div className={css.meta}>
            {item.needs.map((n) => (
              <div key={n.key}>
                {purpose(n)} · {n.required ? '必需' : '补充'}
                <BoundTo bindings={[n]} />
              </div>
            ))}
            {item.kind !== 'once' && <span>来源约定第 {item.agreement_version} 版</span>}
          </div>
        </details>
        <Select
          appearance="setting"
          className={css.choice}
          aria-label={item.name + '的处理方式'}
          value={state ?? ''}
          onChange={(e) => select(e.target.value as Action)}
        >
          <option value="">选择处理方式</option>
          {item.allowed.map((a) => (
            <option key={a} value={a}>
              {operations[a]}
            </option>
          ))}
        </Select>
      </div>
      <div className={css.subtle}>
        {item.references
          .map((ref) =>
            ref.role === 'reference'
              ? '低吸参考价来自此连接，移除前须结束本次观察'
              : (ref.role === 'primary' ? '主用' : '备用') +
                ' · ' +
                (ref.required ? '必需' : '补充'),
          )
          .join('，')}
        {activity.collecting && ' 正在取数'}
        {!!activity.jobs && ' · ' + activity.jobs + ' 项待执行或进行中'}
        {!!activity.notifications && ' · ' + activity.notifications + ' 条待发或发送中'}
      </div>
      {item.alternative && !review && (!choice || choice.action === item.alternative.action) && (
        <div className={css.subtle}>
          {choice ? '处理后' : '可保留'} ·{' '}
          {item.alternative.bindings.map((b) => routeName(b.primary)).join('、') || '取消补充项'}
        </div>
      )}
      {choice && consequence[choice.action] && (
        <span className={css.subtle}>{consequence[choice.action]}</span>
      )}
      {choice?.action === 'rebind' && (
        <>
          {choice.bindings?.map((b) => {
            const spec = item.needs.find((n) => n.key === b.key)
            if (!spec) return null
            return (
              <div key={b.key} className={css.subtle}>
                {purpose(spec)} · 处理后
                <BoundTo
                  bindings={[
                    {
                      key: b.key,
                      primary: match(spec, b.primary),
                      backup: match(spec, b.backup),
                      fallback_on: b.fallback_on,
                    },
                  ]}
                />
              </div>
            )
          })}
          <Button
            variant="ghost"
            onClick={() => {
              setRevising(choice)
              setReview('rebind')
              update(undefined)
            }}
          >
            重新选择
          </Button>
        </>
      )}
      {review === 'rebind' && (
        <BindingEditor
          target={item}
          omit={omit}
          current={revising?.bindings}
          cancel={() => {
            update(revising)
            setReview(undefined)
          }}
          save={(bindings) => {
            update(decide(item, 'rebind', bindings))
            setReview(undefined)
          }}
        />
      )}
      {review && review !== 'rebind' && item.confirmations[review] && (
        <div className={css.caution}>
          <strong>
            {operations[review]} · {item.name}
          </strong>
          <p>{review === 'delete' ? effects(item) : consequence[review]}</p>
          <div className={css.line}>
            <Button
              variant="outline"
              onClick={() => {
                update(decide(item, review))
                setReview(undefined)
              }}
            >
              确认选择{operations[review]}
            </Button>
            <Button variant="ghost" onClick={() => select()}>
              取消此项
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

export function RemovalChoices({
  impact,
  choices,
  update,
  deleteDefinition,
  setDeleteDefinition,
}: {
  impact: Impact
  choices: Selections
  update: (next: Selections) => void
  deleteDefinition: boolean
  setDeleteDefinition: (v: boolean) => void
}) {
  const eligible = candidates(impact.items, choices, 'switch')
  const pausable = candidates(impact.items, choices, 'pause')
  const batch = (items: Affected[], action: Action) =>
    update({ ...choices, ...Object.fromEntries(items.map((i) => [i.key, decide(i, action)])) })
  return (
    <div className={css.stack}>
      <div>
        <strong>
          {impact.items.length
            ? '有 ' + impact.items.length + ' 项需要处理'
            : '没有任务依赖这条连接'}
        </strong>
        <p className={css.subtle}>
          移除后会清除这个账户的本机凭据，并丢弃迟到结果。已经交给渠道的消息可能仍在途中。
        </p>
        {!!impact.counts.shadow && (
          <p className={css.warning}>
            其中 {impact.counts.shadow} 条同时在模拟跟踪，每条只计算一次。
          </p>
        )}
        {impact.routes.length > 0 && (
          <p>此连接仍被以下取数偏好使用，确认后一起解除。{impact.routes.map(purpose).join('、')}</p>
        )}
        <History impact={impact} />
        {impact.custom &&
          (impact.shared ? (
            <p>还有 {impact.shared} 个账户使用同一接口，将保留接口定义和其他账户的凭据。</p>
          ) : (
            <label className={css.line}>
              <input
                type="checkbox"
                checked={deleteDefinition}
                onChange={(e) => setDeleteDefinition(e.target.checked)}
              />
              同时删除这个自定义接口的定义
            </label>
          ))}
      </div>
      {(eligible.length > 0 || pausable.length > 0) && (
        <div className={css.line}>
          {!!eligible.length && (
            <Button variant="outline" size="sm" onClick={() => batch(eligible, 'switch')}>
              将 {eligible.length} 个委托切换到约定备源
            </Button>
          )}
          {!!pausable.length && (
            <Button variant="outline" size="sm" onClick={() => batch(pausable, 'pause')}>
              暂停并解绑剩余 {pausable.length} 项
            </Button>
          )}
        </div>
      )}
      <ul className={css.list}>
        {impact.items.map((item) => (
          <ObjectRow
            key={item.key + item.version}
            item={item}
            omit={impact.connection_id}
            choice={choices[item.key]}
            update={(c) => {
              const next = { ...choices }
              if (c) next[item.key] = c
              else delete next[item.key]
              update(next)
            }}
          />
        ))}
      </ul>
    </div>
  )
}
