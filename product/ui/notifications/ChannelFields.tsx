import { NotificationSwitch } from './NotificationSwitch.js'
import { BarkFields } from './BarkFields.js'
import { SecretField, SecretInput } from './SecretField.js'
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
import { pushForm } from './push-forms.js'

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

  const push = pushForm(section)
  const detectedKey = section === 'wecom' ? extractWecomKey(String(draft.external.key ?? '')) : null

  return (
    <>
      <NotificationSwitch
        label={'启用' + channelLabels[section] + '提醒'}
        description={
          section === 'app'
            ? '在火火界面内实时显示提醒，支持直接回访委托与证据。'
            : section === 'email'
              ? '有提问或确认等满 5 分钟后，火火会把同一对话中仍待处理的事项合并成一封邮件。委托提醒按原计划发送。'
              : section === 'bark'
                ? '通过 Bark 推送到 iPhone。仍待处理的提醒可能补发一次。'
                : '启用后，接收方能看到标题、正文和可用的回访链接。仍待处理的提醒可能补发一次。'
        }
        checked={draft.channelEnabled && !clearing}
        disabled={clearing}
        onChange={(channelEnabled) => change({ channelEnabled })}
      />

      {!config.enabled && (
        <p className={notifyCss.noticeBanner} data-tone="warn" role="status">
          提醒总开关当前关闭。保存本渠道配置后仍不会发送提醒，开启总开关后自动生效。
        </p>
      )}

      {section === 'bark' ? (
        <BarkFields
          saved={saved}
          input={draft.external}
          change={(external) => change({ external })}
        />
      ) : (
        push && (
          <FieldGroup
            title={push.group === '聊天机器人' ? '机器人凭据与目标' : '推送凭据'}
            hint={push.hint}
          >
            {push.fields.map((field) => (
              <SecretField
                key={field.name}
                field={field}
                id={'hh-' + section + '-' + (push.fields.length === 1 ? 'key' : field.name)}
                value={String(draft.external[field.name] ?? '')}
                saved={!!saved?.secret_saved?.[field.name]}
                disabled={clearing}
                onChange={(value) => setExternal(field.name, value)}
              />
            ))}
            {detectedKey && !clearing && (
              <div className={notifyCss.extractTip} role="status">
                <span>检测到完整 Webhook 网址，只需保留 key 值。</span>
                <button type="button" onClick={() => setExternal(push.fields[0].name, detectedKey)}>
                  提取密钥
                </button>
              </div>
            )}
          </FieldGroup>
        )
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
            <span>
              保存时清除本渠道凭据并停用，恢复时需重新填写。
              {config.channels.length === 1 &&
                config.channels[0] === section &&
                '清除后将改用应用内提醒。'}
            </span>
          </label>
        </details>
      )}
    </>
  )
}
