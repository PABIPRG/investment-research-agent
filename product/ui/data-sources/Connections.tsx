import {
  Button,
  IconChevronRightOutlineRegular,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  capabilityLabels,
  forConnection,
  healthLabels,
  reasonLabels,
  targetLabel,
  tierLabels,
  type Connection,
  type DataPlaneState,
} from './model.js'
import { sourceWarning } from './coverage.js'
import type { Action } from './SourceCoverage.js'
import css from './DataPlane.module.css'

type Manage = 'credentials' | 'scope' | 'usage' | 'verify' | 'edit' | 'remove'

export function ConnectionSwitch({
  account: c,
  disabled,
  command,
}: {
  account: Connection
  disabled: boolean
  command: Action
}) {
  return (
    <Switch
      label={'使用' + c.display_name}
      checked={c.enabled}
      disabled={disabled || (!c.enabled && !c.configured)}
      onChange={(enabled) =>
        void command(
          forConnection(c, { enabled }),
          c.display_name + (enabled ? ' 已启用' : ' 已停用'),
        )
      }
    />
  )
}

function ConnectionStatus({
  account: c,
  upstreams,
}: {
  account: Connection
  upstreams: DataPlaneState['upstreams']
}) {
  const warning = sourceWarning(c, upstreams)
  if (warning) return <span className={css.warn}>{warning}</span>
  return <span>{!c.enabled ? '已停用' : (healthLabels[c.health.status] ?? '未检测')}</span>
}

export function Connections({
  state,
  disabled,
  open,
  command,
  custom,
}: {
  state: DataPlaneState
  disabled: boolean
  open: (kind: Manage, account: Connection) => void
  command: Action
  custom: () => void
}) {
  return (
    <section>
      <ul className={css.list} aria-label="数据服务">
        {state.connections.map((c) => (
          <li className={css.connection} key={c.connection_id}>
            <details className={css.manage}>
              <summary aria-label={'管理连接 ' + c.display_name}>
                <IconChevronRightOutlineRegular size={16} />
                <span className={css.identity}>
                  <span className={css.name}>
                    <strong>{c.display_name}</strong>
                    <Tag tone="quiet">{tierLabels[c.tier] ?? c.tier_label}</Tag>
                  </span>
                  <span className={css.details}>
                    <span>优先级 {c.priority}</span>
                    <ConnectionStatus account={c} upstreams={state.upstreams} />
                    {c.scope_status !== 'active' && (
                      <span className={css.warn}>
                        {reasonLabels[c.scope_status] ?? '使用范围待核对'}
                      </span>
                    )}
                    {!c.configured && <span className={css.warn}>待配置凭据</span>}
                  </span>
                </span>
              </summary>
              <div className={css.manageBody}>
                <p className={css.note}>
                  {c.capabilities.map((k) => capabilityLabels[k] ?? k).join('、')}
                </p>
                <div className={css.actions}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => open('scope', c)}
                  >
                    使用范围
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => open('usage', c)}
                  >
                    使用情况
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => open('verify', c)}
                  >
                    测试连接
                  </Button>
                  {c.config_schema.length > 0 && (c.configured || c.enabled) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => open('credentials', c)}
                    >
                      配置凭据
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => open('edit', c)}
                  >
                    编辑连接
                  </Button>
                  {c.removable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() => open('remove', c)}
                    >
                      移除连接
                    </Button>
                  )}
                </div>
                <details className={css.history}>
                  <summary>连接详情和最近请求</summary>
                  <p className={css.note}>
                    {c.description} · {c.adapter_id} · 版本 {c.revision}
                  </p>
                  {c.endpoint_url && <p className={css.note}>接口地址 {c.endpoint_url}</p>}
                  {c.scope.expires_at && (
                    <p className={css.note}>
                      到期时间 {new Date(c.scope.expires_at * 1000).toLocaleString('zh-CN')}
                    </p>
                  )}
                  {c.scope.max_days && (
                    <p className={css.note}>单次最多查询 {c.scope.max_days} 个自然日</p>
                  )}
                  {c.history.length === 0 && <p className={css.note}>还没有访问记录</p>}
                  {c.history.map((row, index) => (
                    <p className={css.note} key={index}>
                      {new Date(row.created_at).toLocaleString('zh-CN')} · {targetLabel(row)} ·{' '}
                      {row.quality
                        ? `${row.quality.expected} 日中 ${row.quality.accepted} 日通过，${row.quality.reason}，未用于计算`
                        : row.reason
                          ? (reasonLabels[row.reason] ?? '请求未完成')
                          : '成功'}
                    </p>
                  ))}
                </details>
              </div>
            </details>
            <div className={css.toggle}>
              {!c.configured && c.config_schema.length > 0 && !c.enabled ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => open('credentials', c)}
                >
                  配置凭据
                </Button>
              ) : (
                <ConnectionSwitch account={c} disabled={disabled} command={command} />
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className={css.actions}>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={custom}>
          添加自定义 HTTP 数据源
        </Button>
      </div>
    </section>
  )
}
