import { StatusTag } from '../shared/StatusTag.js'
import { useState } from 'react'
import page from '../shared/Page.module.css'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './Channels.module.css'
import { channelGroups, channelPresentations } from './channel-presentation.js'
import type { ChannelKey, EditSection } from './editor-model.js'
import type { Config } from './model.js'

function ChannelIcon({ channel }: { channel: ChannelKey }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  if (channel === 'app' || channel === 'webpush') {
    return (
      <svg {...common}>
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
      </svg>
    )
  }
  if (channel === 'bark' || channel === 'wxpusher' || channel === 'pushover') {
    return (
      <svg {...common}>
        <rect x="5" y="2" width="14" height="20" rx="3" />
        <path d="M10 18h4" />
      </svg>
    )
  }
  if (
    channel === 'wecom' ||
    channel === 'feishu' ||
    channel === 'dingtalk' ||
    channel === 'pushplus'
  ) {
    return (
      <svg {...common}>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
    )
  }
  if (channel === 'serverchan' || channel === 'telegram') {
    return (
      <svg {...common}>
        <path d="M22 2 11 13" />
        <path d="m22 2-7 20-4-9-9-4 20-7z" />
      </svg>
    )
  }
  if (channel === 'gotify' || channel === 'ntfy' || channel === 'webhook') {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="18" height="7" rx="2" />
        <rect x="3" y="14" width="18" height="7" rx="2" />
        <path d="M7 6.5h.5M7 17.5h.5" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  )
}

export function ChannelCards({
  config,
  beforeFilter,
  disabled,
  onConfigure,
  onTest,
}: {
  config: Config
  beforeFilter: () => void
  disabled: boolean
  onConfigure: (section: EditSection) => void
  onTest: (channel: ChannelKey) => void
}) {
  const [filter, setFilter] = useState('全部')
  const channels = channelPresentations(config)
  const groups = ['全部', '已启用', ...channelGroups]
  const items = channels.filter(
    (item) => filter === '全部' || (filter === '已启用' ? item.enabled : item.group === filter),
  )
  return (
    <div className={css.channelGrid}>
      <div className={page.chips} role="group" aria-label="筛选提醒渠道">
        {groups.map((group) => (
          <button
            type="button"
            key={group}
            aria-pressed={filter === group}
            onClick={() => {
              if (group === filter) return
              beforeFilter()
              setFilter(group)
            }}
          >
            {group}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <article
          key={item.key}
          className={css.channelCard}
          aria-label={item.label}
          data-active={item.tone === 'active' ? 'true' : undefined}
        >
          <div className={css.cardHead}>
            {item.tone === 'active' ? (
              <span
                className={css.statusLight}
                data-light={config.enabled ? 'on' : 'paused'}
                aria-hidden="true"
              />
            ) : (
              <ChannelIcon channel={item.key} />
            )}
            <strong>{item.label}</strong>
            <span className={css.kindTag}>{item.kindLabel}</span>
            <StatusTag tone={item.tone}>{item.statusLabel}</StatusTag>
          </div>
          <p className={css.cardDesc}>{item.description}</p>
          <span className={css.cardMeta} data-muted={!item.configured || undefined}>
            {item.summary}
          </span>
          {item.detail && <span className={css.cardMetaDetail}>{item.detail}</span>}
          <div className={css.cardActions}>
            <Button
              size="sm"
              aria-label={`测试${item.label}提醒`}
              title={item.testDisabledReason}
              disabled={disabled || !item.testable}
              onClick={() => (item.key === 'webpush' ? onConfigure('webpush') : onTest(item.key))}
            >
              {item.key === 'webpush' ? '选择测试设备' : '发送测试'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-label={`配置${item.label}`}
              disabled={disabled}
              onClick={() => onConfigure(item.key)}
            >
              配置
            </Button>
          </div>
          <span className={css.cardHint}>{item.testDisabledReason || '配置就绪，可发送测试'}</span>
        </article>
      ))}
    </div>
  )
}
