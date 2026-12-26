import {
  actionSummary,
  simulationChange,
  watchDependency,
  operations,
  effects,
  grantSummary,
  type Preview,
  type Receipt,
} from '../../source-agreements.js'
import { ChatGrantPanel } from './ChatGrantPanel.js'
import { BoundTo } from './SourceBinding.js'
import { purpose, receiptNotice } from './agreement-model.js'
import css from './Agreements.module.css'

export function Review({ preview }: { preview: Preview }) {
  const p = preview.plan
  const when = new Date(preview.confirmation.expires_at * 1000).toLocaleTimeString('zh-CN')
  return (
    <div className={css.stack}>
      <strong>
        {p.operation === 'bind'
          ? '保存约定 · '
          : p.operation === 'bind_many'
            ? '确认推荐来源 · '
            : p.operation === 'grant_chat'
              ? '确认对话使用范围 · '
              : '移除连接 · '}
        {p.name}
      </strong>
      {p.operation === 'grant_chat' ? (
        <ChatGrantPanel plan={p} />
      ) : p.operation === 'bind_many' ? (
        <>
          {p.items.map((item) => (
            <div key={item.target} className={css.row}>
              <strong>{item.name}</strong>
              {item.prior.length > 0 && (
                <details>
                  <summary>查看原约定</summary>
                  <BoundTo bindings={item.prior} />
                </details>
              )}
              <BoundTo bindings={item.bindings} />
              {item.prior.length > 0 && <p>保存为第 {item.agreement_version} 版。旧执行将失效。</p>}
              {item.detail.shadow && <strong>{simulationChange(item.detail)}</strong>}
              {item.revalidate && <p>将重新安排这条策略的回测。</p>}
              {!!item.grants?.length && <p>{grantSummary(item.grants)}</p>}
              {item.background === false && <p>后台验证目前关闭，确认来源后也不会自动跟踪。</p>}
              {item.enrolled === false && <p>这条策略尚未加入后台计划。</p>}
            </div>
          ))}
          {!!p.skipped?.length && (
            <p className={css.warning}>
              另有 {p.skipped.length} 项这次不能确认：
              {p.skipped.map((s) => s.name + '（' + s.reason + '）').join('；')}
            </p>
          )}
        </>
      ) : p.operation === 'bind' ? (
        <>
          {p.prior.length > 0 && (
            <details>
              <summary>查看原约定</summary>
              <BoundTo bindings={p.prior} />
            </details>
          )}
          {p.bindings.map((b) => (
            <div key={b.key} className={css.row}>
              <strong>
                {purpose(b)} · {b.required ? '必需' : '补充'}
              </strong>
              <BoundTo bindings={[b]} />
            </div>
          ))}
          <p>
            保存为第 {p.agreement_version} 版。
            {p.requires_low_quote && watchDependency}
            {p.pause_simulation && <strong>{simulationChange(p.pause_simulation)}</strong>}
            {p.revalidate && '将重新安排这条策略的回测。'}
            {p.state === 'paused'
              ? '这项任务仍保持暂停。'
              : '旧执行将失效，后续按这里确认的来源取数。'}
          </p>
        </>
      ) : (
        <>
          <p>
            已选处理方式 {p.items.length} 项，待选择 0 项。一起解除 {p.routes.length}{' '}
            项取数偏好并清除本机凭据。
          </p>
          {!!p.items.length && <p>{actionSummary(p.items)}</p>}
          {p.custom && <p>{p.delete_definition ? '同时删除接口定义。' : '保留接口定义。'}</p>}
          <ul className={css.list}>
            {p.items.map((item) => (
              <li className={css.row} key={item.target}>
                <div className={css.line}>
                  <strong className={css.grow}>{item.name}</strong>
                  <span className={item.cleanup ? css.warning : ''}>{operations[item.action]}</span>
                </div>
                <BoundTo bindings={item.bindings} />
                {item.action === 'rebind' && item.detail.shadow && (
                  <strong>{simulationChange(item.detail)}</strong>
                )}
                {item.kind === 'strategy' &&
                  item.bindings.length > 0 &&
                  item.detail.can_revalidate !== false && <span>生效中的计划将重新安排回测。</span>}
                {item.cleanup && <p className={css.warning}>{effects(item)}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className={css.subtle}>请在 {when} 前确认。任务或权限发生变化时，需要重新核对。</p>
    </div>
  )
}
export function Result({ receipt: r }: { receipt: Receipt }) {
  return (
    <div className={css.stack}>
      <strong role="status">{receiptNotice(r)}</strong>
      {r.removed && !!r.items.length && <p>{actionSummary(r.items)}</p>}
      {!!r.failed?.length && (
        <p className={css.warning}>
          未完成 {r.failed.length} 项：
          {r.failed.map((s) => s.name + '（' + s.reason + '）').join('；')}
        </p>
      )}
      {!!r.skipped?.length && (
        <p className={css.warning}>
          未纳入 {r.skipped.length} 项：
          {r.skipped.map((s) => s.name + '（' + s.reason + '）').join('；')}
        </p>
      )}
      <ul className={css.list}>
        {r.items.map((item) => (
          <li key={item.target} className={css.row}>
            <span>{item.name}</span>
            <span className={css.subtle}>
              {operations[item.action]}
              {item.agreement_version ? ' · 第 ' + item.agreement_version + ' 版' : ''}
              {item.revalidation && ' · 已安排重新回测'}
              {!!item.deleted && ' · 已保存删除前快照'}
            </span>
          </li>
        ))}
      </ul>
      <small className={css.subtle}>操作编号 {r.operation_id}</small>
    </div>
  )
}
