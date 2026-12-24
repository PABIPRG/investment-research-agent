import { useId, type RefObject } from 'react'
import { rightLabels } from '../../source-agreements.js'
import { Select } from '../shared/Select.js'
import type { Connection, Coverage, Scope } from './model.js'
import { changeRight, commonRight, savedRight } from './scope-editor.js'
import { chatRights } from './coverage.js'
import scopeCss from './Scope.module.css'
import css from './DataPlane.module.css'

const storage = ['retain', 'derived', 'report', 'raw_export', 'notify']

export function ScopePermissions({
  account: c,
  targets,
  draft,
  setDraft,
  busy,
  advanced,
  expanded,
}: {
  account: Connection
  targets: (Coverage | 'default')[]
  draft: Scope
  setDraft: (scope: Scope) => void
  busy: boolean
  advanced: RefObject<HTMLDetailsElement>
  expanded?: boolean
}) {
  const formId = useId()
  const directory =
    c.adapter_id === 'directory' &&
    targets.every((t) => t === 'default' || t.capability === 'security_directory')
  const basic = directory ? ['query', 'local', 'directory'] : ['query', 'local', 'batch']
  const renderRight = (key: keyof typeof rightLabels) => {
    if (key === 'directory' && c.adapter_id !== 'directory') return null
    const value = commonRight(draft, targets, key)
    const current = savedRight(c, targets, key)
    const saved =
      current &&
      {
        allow: '当前允许',
        unknown: '当前暂不使用',
        deny: '当前禁止',
        mixed: '当前权限不同',
      }[current]
    const label = rightLabels[key]
    const description = formId + '-' + key
    return (
      <label className={scopeCss.row} key={key}>
        <span>
          {label}
          {saved && <small id={description}>{saved}</small>}
        </span>
        <Select
          appearance="setting"
          aria-label={label}
          aria-describedby={saved ? description : undefined}
          disabled={busy || !targets.length}
          value={value}
          onChange={(e) => setDraft(changeRight(draft, targets, key, e.target.value))}
        >
          {value === 'mixed' && (
            <option value="mixed" disabled>
              设置不同
            </option>
          )}
          <option value="">
            {!targets.length
              ? '未选范围'
              : targets[0] === 'default'
                ? '使用内置默认'
                : '跟随默认设置'}
          </option>
          <option value="allow">允许</option>
          <option value="unknown">暂不使用（待确认）</option>
          <option value="deny">禁止</option>
        </Select>
      </label>
    )
  }
  const keys = Object.keys(rightLabels) as (keyof typeof rightLabels)[]
  const conversation = directory
    ? []
    : keys.filter((k) => ['model', 'session', 'evidence'].includes(k))
  const more = keys.filter((k) => !basic.includes(k) && !conversation.includes(k))
  const needed = chatRights.filter((key) => savedRight(c, targets, key) !== 'allow')
  return (
    <>
      <h3 className={scopeCss.title}>{directory ? '证券匹配' : '查询与查看'}</h3>
      {directory && (
        <p className={css.note}>聊天只在本机匹配证券，不会把聊天内容发给外部联想服务。</p>
      )}
      <div className={scopeCss.rights}>
        {keys.filter((k) => basic.includes(k)).map(renderRight)}
      </div>
      <details className={css.sources} ref={advanced} open={expanded}>
        <summary className={scopeCss.advanced}>
          <span>
            高级设置
            <small>
              {directory ? '检测、后台任务、存储与导出' : '对话分析、检测、后台任务、存储与导出'}
            </small>
          </span>
        </summary>
        {!directory && targets.length > 0 && (
          <p className={css.note}>
            {c.scope.recipients || c.scope.fields || c.scope.expires_at
              ? '当前连接有接收方、字段或期限限制，不能用于对话。'
              : needed.length
                ? '按当前权限，对话分析还需核对' +
                  needed.map((key) => rightLabels[key]).join('、') +
                  '。'
                : '对话所需权限已允许。一次查询多只证券还需要批量查询权限。'}
          </p>
        )}
        {conversation.length > 0 && (
          <div className={scopeCss.rights}>{conversation.map(renderRight)}</div>
        )}
        <h3 className={scopeCss.title}>检测、计算与后台任务</h3>
        <div className={scopeCss.rights}>
          {more.filter((key) => !storage.includes(key)).map(renderRight)}
        </div>
        <h3 className={scopeCss.title}>存储、导出与通知</h3>
        <div className={scopeCss.rights}>
          {more.filter((key) => storage.includes(key)).map(renderRight)}
        </div>
      </details>
    </>
  )
}
