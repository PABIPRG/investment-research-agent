import { useRef, useState, type ReactNode } from 'react'
import css from '../Form.module.css'
import { FieldGroup } from '../shared/FieldGroup.js'
import page from '../shared/Page.module.css'
import { SlidingPill } from '../shared/SlidingPill.js'
import notifyCss from './Editor.module.css'
import emailCss from './EmailFields.module.css'
import type { NotificationDraft } from './editor-model.js'
import {
  EMAIL_PRESETS,
  effectiveEmailSecurity,
  matchEmailPresetByAddress,
  matchEmailPresetByHost,
  normalizeEmailSecurity,
  type EmailProviderPreset,
  type EmailSecurity,
} from './email-presets.js'
import type { Config } from './model.js'

export function EmailFields({
  config,
  draft,
  clearing,
  change,
  renderPasswordInput,
}: {
  config: Config
  draft: NotificationDraft
  clearing: boolean
  change: (patch: Partial<NotificationDraft>) => void
  renderPasswordInput: () => ReactNode
}) {
  const saved = config.external.email
  const host = String(draft.external.host ?? '')
  const port = String(draft.external.port ?? '')
  const security = normalizeEmailSecurity(draft.external.security)
  const username = String(draft.external.username ?? '')
  const sender = String(draft.external.sender ?? '')
  const destination = String(draft.external.destination ?? '')

  const activePreset = matchEmailPresetByHost(host)
  const detectedPreset = matchEmailPresetByAddress(sender)
  const [showAllPresets, setShowAllPresets] = useState(
    () => !!activePreset && !activePreset.featured,
  )
  const securityGroup = useRef<HTMLDivElement>(null)

  const setExternal = (patch: Record<string, string | number>) =>
    change({ external: { ...draft.external, ...patch } })

  const needsApplyDetected =
    !!detectedPreset &&
    (host.trim().toLowerCase() !== detectedPreset.host ||
      port.trim() !== String(detectedPreset.port) ||
      effectiveEmailSecurity(port, security) !== detectedPreset.security)

  const applyPreset = (preset: EmailProviderPreset) => {
    const patch: Record<string, string | number> = {
      host: preset.host,
      port: preset.port,
      security: preset.security,
    }
    if (!username.trim() && sender.trim()) patch.username = sender.trim()
    if (!destination.trim() && sender.trim()) patch.destination = sender.trim()
    setExternal(patch)
  }

  const autoMode = effectiveEmailSecurity(port, 'auto')
  const portNum = Number(port.trim())
  const protocolMismatch =
    (portNum === 465 && security === 'starttls') || (portNum === 587 && security === 'ssl')

  const featured = EMAIL_PRESETS.filter((p) => p.featured)
  const moreCount = EMAIL_PRESETS.length - featured.length
  const visiblePresets = showAllPresets ? EMAIL_PRESETS : featured

  const securityOptions: { value: EmailSecurity; label: string }[] = [
    { value: 'auto', label: `自动（${autoMode === 'ssl' ? 'SSL' : 'STARTTLS'}）` },
    { value: 'ssl', label: 'SSL / TLS' },
    { value: 'starttls', label: 'STARTTLS' },
  ]

  return (
    <>
      <FieldGroup
        title="收发地址"
        hint="先填写发件邮箱，主流邮箱将自动推荐 SMTP 主机、端口与加密方式。"
      >
        <div className={css.grid}>
          <label>
            <span className={notifyCss.fieldLabel}>发件邮箱</span>
            <input
              type="email"
              autoComplete="off"
              maxLength={1000}
              disabled={clearing}
              value={sender}
              placeholder="例如 name@163.com"
              onChange={(e) => setExternal({ sender: e.target.value })}
            />
          </label>
          <label>
            <span className={notifyCss.fieldHead}>
              <span className={notifyCss.fieldLabel}>收件邮箱</span>
              {!clearing && sender.trim() && destination.trim() !== sender.trim() && (
                <button
                  type="button"
                  className={emailCss.inlineLink}
                  onClick={() => setExternal({ destination: sender.trim() })}
                >
                  同发件邮箱
                </button>
              )}
            </span>
            <input
              type="email"
              autoComplete="off"
              maxLength={1000}
              disabled={clearing}
              value={destination}
              placeholder="接收提醒的邮箱地址"
              onChange={(e) => setExternal({ destination: e.target.value })}
            />
          </label>
        </div>

        {needsApplyDetected && detectedPreset && !clearing && (
          <div className={notifyCss.extractTip} role="status">
            <span>
              已识别为 <strong>{detectedPreset.name}</strong>，推荐 {detectedPreset.host}:
              {detectedPreset.port}（{detectedPreset.security === 'ssl' ? 'SSL' : 'STARTTLS'}）
            </span>
            <button type="button" onClick={() => applyPreset(detectedPreset)}>
              一键填入
            </button>
          </div>
        )}
      </FieldGroup>

      <FieldGroup
        title="服务器与加密"
        hint="点选常用邮箱可一键填入参数，也可手动修改主机、端口与加密方式。"
      >
        <div className={page.chips} role="group" aria-label="常用邮箱快捷配置">
          {visiblePresets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={clearing}
              aria-pressed={activePreset?.id === preset.id}
              onClick={() => applyPreset(preset)}
            >
              {preset.name}
            </button>
          ))}
          {moreCount > 0 && (
            <button
              type="button"
              disabled={clearing}
              className={emailCss.moreToggle}
              aria-expanded={showAllPresets}
              onClick={() => setShowAllPresets((v) => !v)}
            >
              {showAllPresets ? '收起' : `更多邮箱 +${moreCount}`}
            </button>
          )}
        </div>

        <div className={emailCss.hostPortGrid}>
          <label>
            <span className={notifyCss.fieldLabel}>SMTP 主机</span>
            <input
              type="text"
              autoComplete="off"
              maxLength={253}
              disabled={clearing}
              value={host}
              placeholder="例如 smtp.163.com"
              onChange={(e) => setExternal({ host: e.target.value })}
            />
          </label>
          <label>
            <span className={notifyCss.fieldLabel}>端口</span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={5}
              disabled={clearing}
              value={port}
              placeholder="465 / 587"
              onChange={(e) => setExternal({ port: e.target.value.replace(/[^\d]/g, '') })}
            />
          </label>
        </div>

        <div className={emailCss.securityRow}>
          <span className={notifyCss.fieldLabel} id="hh-email-security-label">
            加密方式
          </span>
          <div
            ref={securityGroup}
            className={emailCss.segmented}
            role="group"
            aria-labelledby="hh-email-security-label"
          >
            <SlidingPill container={securityGroup} selected={security} />
            {securityOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                disabled={clearing}
                aria-pressed={security === opt.value}
                onClick={() => setExternal({ security: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {protocolMismatch && (
          <p className={notifyCss.noticeBanner} data-tone="warn" role="status">
            {portNum === 465
              ? '465 端口通常使用隐式 SSL/TLS，选为 STARTTLS 容易连接超时。'
              : '587 端口通常使用 STARTTLS，选为隐式 SSL 容易握手失败。'}
          </p>
        )}
      </FieldGroup>

      <FieldGroup
        title="发信认证"
        hint={
          activePreset?.authHint ||
          detectedPreset?.authHint ||
          '多数邮箱需填写客户端授权码而非登录密码；免认证服务器可留空。'
        }
      >
        <div className={css.grid}>
          <label>
            <span className={notifyCss.fieldHead}>
              <span className={notifyCss.fieldLabel}>
                SMTP 用户名 <span className={notifyCss.optionalTag}>选填</span>
              </span>
              {!clearing && sender.trim() && username.trim() !== sender.trim() && (
                <button
                  type="button"
                  className={emailCss.inlineLink}
                  onClick={() => setExternal({ username: sender.trim() })}
                >
                  同发件邮箱
                </button>
              )}
            </span>
            <input
              type="text"
              autoComplete="off"
              maxLength={1000}
              disabled={clearing}
              value={username}
              placeholder="通常与发件邮箱一致"
              onChange={(e) => setExternal({ username: e.target.value })}
            />
          </label>
          <label htmlFor="hh-email-password">
            <span className={notifyCss.fieldHead}>
              <span className={notifyCss.fieldLabel}>
                SMTP 密码 / 授权码 <span className={notifyCss.optionalTag}>选填</span>
              </span>
              {saved?.secret_saved?.password && <span className={notifyCss.savedTag}>已保存</span>}
            </span>
            {renderPasswordInput()}
          </label>
        </div>
      </FieldGroup>
    </>
  )
}
