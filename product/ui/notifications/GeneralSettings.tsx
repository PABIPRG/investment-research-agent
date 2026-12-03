import panel from '../shared/Panel.module.css'
import css from './GeneralSettings.module.css'
import type { Config } from './model.js'

function BellIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  )
}

function quietDescription(config: Config) {
  if (!config.quiet_hours) return '未限制发送时段，触发提醒后将立即按渠道发送。'
  const tz = config.timezone === 'Asia/Shanghai' ? '北京时间' : config.timezone
  if (config.quiet_hours.start === config.quiet_hours.end) {
    return `${tz} · 全天静默，新触发的提醒将暂缓发送。`
  }
  return `${tz} · 时段内新触发的提醒将顺延至结束后发送。`
}

export function GeneralSettings({
  config,
  disabled,
  toggling,
  toggleError,
  onToggleEnabled,
  onEditSchedule,
}: {
  config: Config
  disabled: boolean
  toggling: boolean
  toggleError: string
  onToggleEnabled: (next: boolean) => void
  onEditSchedule: () => void
}) {
  return (
    <>
      <div className={css.grid}>
        <article className={css.card} data-active={config.enabled ? 'true' : undefined}>
          <div className={css.identity}>
            <span className={css.icon}>
              <BellIcon />
            </span>
            <div className={css.copy}>
              <div className={css.titleRow}>
                <strong>提醒总开关</strong>
                <span className={panel.badge} data-tone={config.enabled ? 'active' : 'muted'}>
                  {config.enabled ? '已开启' : '已关闭'}
                </span>
              </div>
              <p className={css.desc}>
                {config.enabled
                  ? '按已确认的委托与策略约定，通过已启用渠道发送提醒。'
                  : '已暂停发送新提醒，各项约定仍保留；已在途消息无法撤回。'}
              </p>
            </div>
          </div>
          <div className={css.control}>
            {toggling && (
              <span className={css.switchState} role="status">
                保存中…
              </span>
            )}
            <input
              type="checkbox"
              role="switch"
              aria-label="切换提醒总开关"
              className={css.switchInput}
              checked={config.enabled}
              disabled={disabled || toggling}
              onChange={(event) => onToggleEnabled(event.target.checked)}
            />
          </div>
        </article>

        <article className={css.card} data-active={config.quiet_hours ? 'true' : undefined}>
          <div className={css.identity}>
            <span className={css.icon}>
              <MoonIcon />
            </span>
            <div className={css.copy}>
              <div className={css.titleRow}>
                <strong>静默时段</strong>
                <span
                  className={`${panel.badge} ${css.timeBadge}`}
                  data-tone={config.quiet_hours ? 'active' : 'muted'}
                >
                  {config.quiet_hours
                    ? `${config.quiet_hours.start}–${config.quiet_hours.end}`
                    : '未设置'}
                </span>
              </div>
              <p className={css.desc}>{quietDescription(config)}</p>
            </div>
          </div>
          <div className={css.control}>
            <button
              type="button"
              className={css.actionBtn}
              disabled={disabled}
              onClick={onEditSchedule}
            >
              {config.quiet_hours ? '调整' : '设置'}
            </button>
          </div>
        </article>
      </div>
      {toggleError && (
        <p role="alert" className={css.inlineError}>
          {toggleError}
        </p>
      )}
    </>
  )
}
