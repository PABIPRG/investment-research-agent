import { Select } from '../shared/Select.js'
import { useState } from 'react'
import type { Personalized } from './model.js'
import ui from '../investment/Sections.module.css'
import panel from '../shared/Panel.module.css'

function CompanionGuidance({
  data,
  busy,
  prepare,
}: {
  data: Personalized
  busy: boolean
  prepare: (payload: Record<string, unknown>) => Promise<void>
}) {
  const [guidance, setGuidance] = useState(data.guidance?.text ?? '')
  return (
    <details className={ui.disclosure}>
      <summary>研究陪伴偏好 · {data.guidance?.text ? '已保存' : '未设置'}</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void prepare({ action: 'guidance', guidance })
        }}
      >
        <p className={ui.muted}>
          可记录关注范围、表达方式、关注与持仓的区别和研究边界。这里只影响研究与复核方式，不授予委托、通知、交易或修改持仓的权限。
        </p>
        <label>
          偏好说明
          <textarea
            value={guidance}
            maxLength={1000}
            disabled={busy}
            onChange={(event) => setGuidance(event.target.value)}
          />
        </label>
        <div className={ui.actions}>
          <button data-variant="primary" type="submit" disabled={busy}>
            预览保存
          </button>
          {data.guidance?.text && (
            <button type="button" disabled={busy} onClick={() => setGuidance('')}>
              清空内容
            </button>
          )}
        </div>
      </form>
    </details>
  )
}
export function PersonalizationOptions({
  data,
  busy,
  prepare,
  days,
  setDays,
}: {
  data: Personalized
  busy: boolean
  prepare: (payload: Record<string, unknown>) => Promise<void>
  days: number
  setDays: (days: number) => void
}) {
  return (
    <>
      <CompanionGuidance
        key={data.guidance?.updated_at ?? 'empty'}
        data={data}
        busy={busy}
        prepare={prepare}
      />
      <details className={ui.disclosure}>
        <summary>
          策略匹配 ·{' '}
          {data.matches.items.length ? `${data.matches.items.length} 项` : '暂无合格策略'}
        </summary>
        <div>
          {!data.matches.items.length && <p className={ui.muted}>暂无通过验证的匹配策略。</p>}
          {data.matches.items.map((item) => (
            <details key={item.strategy_id} className={ui.record}>
              <summary>
                {item.name} · 匹配 {item.match_score} 分
              </summary>
              <p>{item.match_reasons?.map((r) => r.text).join('；')}</p>
              <dl className={ui.facts}>
                {Object.entries(item.breakdown || {}).map(([dim, b]) => (
                  <div key={dim}>
                    <dt>
                      {(
                        {
                          affinity: '标的关联',
                          profile_fit: '偏好契合',
                          shadow: '影子验证',
                          quality: '验证质量',
                          diversification: '分散化',
                        } as Record<string, string>
                      )[dim] || dim}
                    </dt>
                    <dd>
                      {b.score} · {b.notes?.join('；')}
                    </dd>
                  </div>
                ))}
              </dl>
              {item.caution && <p className={ui.muted}>{item.caution}</p>}
            </details>
          ))}
        </div>
      </details>
      <details className={ui.disclosure}>
        <summary>研究兴趣复盘</summary>
        <div>
          <div className={ui.filter}>
            <label>
              复盘窗口
              <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={7}>近 7 天</option>
                <option value={30}>近 30 天</option>
                <option value={90}>近 90 天</option>
              </Select>
            </label>
          </div>
          <p>
            {data.review.data_note ||
              `已收集 ${data.review.overview.signal_count} 条有效偏好记录（跨 ${data.review.overview.active_days} 天），参考稳定度：${data.review.overview.confidence}`}
          </p>
          {data.review.overview.signal_count > 0 && (
            <dl className={ui.metrics}>
              {(
                [
                  ['看到', data.review.funnel.impressions],
                  ['打开', data.review.funnel.opens],
                  ['带入分析', data.review.funnel.analyses],
                  ['反馈', data.review.funnel.feedback],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {data.review.insights.map((i) => (
            <div key={i.id}>
              <strong>{i.title}</strong>
              <p>
                {i.explanation}（{i.evidence_count} 条证据）
              </p>
            </div>
          ))}
          {!!data.review.recent_activity.length && (
            <details>
              <summary>查看最近学习记录</summary>
              {data.review.recent_activity.map((a, i) => (
                <p key={i}>
                  {a.occurred_at} · {a.label}
                </p>
              ))}
            </details>
          )}
        </div>
      </details>
      <details className={ui.disclosure}>
        <summary>
          学习与隐私{' '}
          <span className={panel.badge} data-tone={data.learning.enabled ? 'active' : 'muted'}>
            {data.learning.enabled ? '已启用' : '已暂停'}
          </span>
        </summary>
        <div>
          <p className={ui.muted}>{data.notice}</p>
          <p>
            {data.learning.record_count} 条记录 · 最长保留 {data.learning.retention_days} 天、最多{' '}
            {data.learning.event_cap} 条。
          </p>
          <div className={ui.actions}>
            <button
              disabled={busy}
              onClick={() => void prepare({ action: 'learning', enabled: !data.learning.enabled })}
            >
              {data.learning.enabled ? '暂停本机学习' : '启用本机学习'}
            </button>
            <button
              data-variant="danger"
              disabled={busy || !data.learning.record_count}
              onClick={() => void prepare({ action: 'clear' })}
            >
              清除本机学习记录
            </button>
          </div>
          {!data.profile_is_explicit && (
            <p className={ui.muted}>
              风险偏好尚未填写，匹配暂按默认稳健档示例计算；这不是你的已确认画像。
            </p>
          )}
        </div>
      </details>
    </>
  )
}
