import { useState } from 'react'
import css from '../Form.module.css'
import { FieldGroup } from '../shared/FieldGroup.js'
import notifyCss from './Editor.module.css'
import { EmailFields } from './EmailFields.js'
import {
  extractWecomKey,
  notificationDraft,
  type ChannelKey,
  type NotificationDraft,
} from './editor-model.js'
import { channelLabels, type Config } from './model.js'

function SecretInput({
  id,
  value,
  saved,
  disabled,
  placeholder,
  onChange,
}: {
  id: string
  value: string
  saved: boolean
  disabled: boolean
  placeholder: string
  onChange: (next: string) => void
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className={notifyCss.secretWrap}>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        autoComplete="off"
        maxLength={1000}
        disabled={disabled}
        value={value}
        placeholder={saved ? '已保存，留空保持不变' : placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className={notifyCss.secretToggle}
        disabled={disabled || !value}
        aria-label={visible ? '隐藏输入内容' : '显示输入内容'}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? '隐藏' : '显示'}
      </button>
    </div>
  )
}

export function ChannelFields({
  section,
  config,
  draft,
  change,
}: {
  section: ChannelKey
  config: Config
  draft: NotificationDraft
  change: (patch: Partial<NotificationDraft>) => void
}) {
  const saved = config.external[section]
  const clearing = !!draft.external.clear
  const setExternal = (key: string, value: string | number) =>
    change({ external: { ...draft.external, [key]: value } })

  const wecomRaw = section === 'wecom' ? String(draft.external.key ?? '') : ''
  const detectedKey = section === 'wecom' ? extractWecomKey(wecomRaw) : null

  return (
    <>
      <label className={notifyCss.switchCard} data-checked={draft.channelEnabled && !clearing}>
        <span className={notifyCss.switchCopy}>
          <strong>启用{channelLabels[section]}提醒</strong>
          <span>
            {section === 'app'
              ? '在火火界面内实时显示提醒，支持直接回访委托与证据。'
              : '启用后按全局提醒设置同步发送；新增启用可对当前待处理提醒补投一次。'}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className={notifyCss.switchInput}
          disabled={clearing}
          checked={draft.channelEnabled && !clearing}
          onChange={(e) => change({ channelEnabled: e.target.checked })}
        />
      </label>

      {!config.enabled && (
        <p className={notifyCss.noticeBanner} data-tone="warn" role="status">
          提醒总开关当前关闭。保存本渠道配置后仍不会发送提醒，开启总开关后自动生效。
        </p>
      )}

      {section === 'wecom' && (
        <FieldGroup
          title="群机器人凭据"
          hint="在企业微信群机器人设置中复制 Webhook 地址的 key 值。"
        >
          <label htmlFor="hh-wecom-key">
            <span className={notifyCss.fieldHead}>
              <span className={notifyCss.fieldLabel}>机器人密钥</span>
              {saved?.secret_saved?.key && <span className={notifyCss.savedTag}>已保存</span>}
            </span>
            <SecretInput
              id="hh-wecom-key"
              value={wecomRaw}
              saved={!!saved?.secret_saved?.key}
              disabled={clearing}
              placeholder="填写 Webhook 中 key= 后的密钥"
              onChange={(value) => setExternal('key', value)}
            />
          </label>
          {detectedKey && !clearing && (
            <div className={notifyCss.extractTip} role="status">
              <span>检测到完整 Webhook 网址，只需保留 key 值。</span>
              <button type="button" onClick={() => setExternal('key', detectedKey)}>
                提取密钥
              </button>
            </div>
          )}
        </FieldGroup>
      )}

      {section === 'serverchan' && (
        <FieldGroup title="推送凭据" hint="仅填写 SendKey 本身，无需填写完整推送网址。">
          <label htmlFor="hh-serverchan-key">
            <span className={notifyCss.fieldHead}>
              <span className={notifyCss.fieldLabel}>SendKey</span>
              {saved?.secret_saved?.sendkey && <span className={notifyCss.savedTag}>已保存</span>}
            </span>
            <SecretInput
              id="hh-serverchan-key"
              value={String(draft.external.sendkey ?? '')}
              saved={!!saved?.secret_saved?.sendkey}
              disabled={clearing}
              placeholder="例如 SCT..."
              onChange={(value) => setExternal('sendkey', value)}
            />
          </label>
        </FieldGroup>
      )}

      {section === 'email' && (
        <EmailFields
          config={config}
          draft={draft}
          clearing={clearing}
          change={change}
          renderPasswordInput={() => (
            <SecretInput
              id="hh-email-password"
              value={String(draft.external.password ?? '')}
              saved={!!saved?.secret_saved?.password}
              disabled={clearing}
              placeholder="邮箱授权码或密码"
              onChange={(value) => setExternal('password', value)}
            />
          )}
        />
      )}

      {section !== 'app' && saved?.configured && (
        <details className={notifyCss.dangerZone} open={clearing || undefined}>
          <summary>清除已保存配置</summary>
          <label className={css.choice}>
            <input
              type="checkbox"
              checked={clearing}
              onChange={(e) =>
                e.target.checked
                  ? change({ external: { clear: true }, channelEnabled: false })
                  : change({
                      external: notificationDraft(config, section).external,
                      channelEnabled: config.channels.includes(section),
                    })
              }
            />
            <span>保存时清除本渠道已保存凭据并停用此渠道；恢复时需重新填写。</span>
          </label>
        </details>
      )}
    </>
  )
}
