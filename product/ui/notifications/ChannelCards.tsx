import panel from '../shared/Panel.module.css'
import css from './Channels.module.css'
import { channelPresentations } from './channel-presentation.js'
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
  if (channel === 'wecom') {
    return (
      <svg {...common}>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
    )
  }
  if (channel === 'serverchan') {
    return (
      <svg {...common}>
        <path d="M22 2 11 13" />
        <path d="m22 2-7 20-4-9-9-4 20-7z" />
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
  disabled,
  onConfigure,
  onTest,
}: {
  config: Config
  disabled: boolean
  onConfigure: (section: EditSection) => void
  onTest: (channel: ChannelKey) => void
}) {
  const items = channelPresentations(config)
  return (
    <div className={css.channelGrid}>
      {items.map((item) => (
        <article
          key={item.key}
          className={css.channelCard}
          data-active={item.enabled && item.configured ? 'true' : undefined}
        >
          <div className={css.cardHead}>
            <div className={css.cardIdentity}>
              <span className={css.channelIcon}>
                <ChannelIcon channel={item.key} />
              </span>
              <div className={css.cardTitleGroup}>
                <div className={css.cardTitleRow}>
                  <strong>{item.label}</strong>
                  <span className={css.kindTag}>{item.kindLabel}</span>
                </div>
                <p className={css.cardDesc}>{item.description}</p>
              </div>
            </div>
            <span className={panel.badge} data-tone={item.tone}>
              {item.statusLabel}
            </span>
          </div>

          <div
            className={css.cardMeta}
            data-muted={item.configured || item.key === 'app' ? undefined : 'true'}
          >
            <span>{item.summary}</span>
            {item.detail && <span className={css.cardMetaDetail}>{item.detail}</span>}
          </div>

          <div className={css.cardFoot}>
            <span className={css.cardHint}>
              {item.testDisabledReason || '配置就绪，可发送测试'}
            </span>
            <div className={css.cardActions}>
              <button
                type="button"
                className={css.testBtn}
                aria-label={`测试${item.label}提醒`}
                title={item.testDisabledReason}
                disabled={disabled || !item.testable}
                onClick={() => (item.key === 'webpush' ? onConfigure('webpush') : onTest(item.key))}
              >
                {item.key === 'webpush' ? '选择测试设备' : '发送测试'}
              </button>
              <button
                type="button"
                aria-label={`配置${item.label}`}
                disabled={disabled}
                onClick={() => onConfigure(item.key)}
              >
                配置
              </button>
            </div>
          </div>
        </article>
      ))}
    </div>
  )
}
