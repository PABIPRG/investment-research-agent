import css from '../Form.module.css'
import { FieldGroup } from '../shared/FieldGroup.js'
import page from '../shared/Page.module.css'
import { Select } from '../shared/Select.js'
import { barkKeyInDraft, barkRetained } from './bark-model.js'
import type { NotificationDraft } from './editor-model.js'
import notifyCss from './Editor.module.css'
import type { Config } from './model.js'
import { NotificationSwitch } from './NotificationSwitch.js'
import { pushForms } from './push-forms.js'
import { SecretField } from './SecretField.js'

const form = pushForms.bark
const fields = Object.fromEntries(form.fields.map((field) => [field.name, field]))
type Input = NotificationDraft['external']

export function BarkFields({
  saved,
  input,
  change,
}: {
  saved: Config['external'][string] | undefined
  input: Input
  change: (next: Input) => void
}) {
  if (input.clear) return null
  const custom = input.server === 'custom'
  const basic = custom && input.auth === 'basic'
  const encrypted = input.encryption !== 'none'
  const [, bits, mode] = String(input.encryption).split('-')
  const detectedKey = barkKeyInDraft(input)
  const edit = (patch: Input) => change({ ...input, ...patch })
  const selectServer = (server: string) => {
    if (server === input.server) return
    // 切回已保存的自建目标时还原认证开关。临时凭据不跨服务器传递。
    const auth = server === 'custom' && saved?.auth === 'basic' ? 'basic' : 'none'
    change({ server, auth, encryption: input.encryption, group: input.group })
  }
  const selectEncryption = (encryption: string) => edit({ encryption, encryption_key: '' })
  const field = (name: string) => (
    <SecretField
      key={input.server + '-' + name}
      field={fields[name]}
      id={'hh-bark-' + (name === 'device_key' ? 'key' : name)}
      value={String(input[name] ?? '')}
      saved={barkRetained(saved, input, name)}
      onChange={(value) => {
        if (name === 'server_url') {
          edit({
            server_url: value,
            device_key: '',
            auth_username: '',
            auth_password: '',
            encryption_key: '',
          })
        } else if (name === 'auth_username') {
          edit({ auth_username: value, auth_password: '' })
        } else {
          edit({ [name]: value })
        }
      }}
    />
  )

  return (
    <>
      <FieldGroup title="Bark 服务器" hint={form.hint}>
        <div className={page.chips} role="group" aria-label="Bark 服务器">
          <button type="button" aria-pressed={!custom} onClick={() => selectServer('official')}>
            官方服务
          </button>
          <button type="button" aria-pressed={custom} onClick={() => selectServer('custom')}>
            自建服务器
          </button>
        </div>
        {custom && (
          <>
            {field('server_url')}
            <p className={css.hint}>
              使用公网 HTTPS 地址，可包含路径前缀。无需添加 /push
              或设备密钥。更换地址后需重新填写凭据。
            </p>
          </>
        )}
        {field('device_key')}
        {detectedKey && (
          <div className={notifyCss.extractTip} role="status">
            <span>仅保留设备密钥，忽略链接中的其他内容。</span>
            <button type="button" onClick={() => edit({ device_key: detectedKey })}>
              提取密钥
            </button>
          </div>
        )}
        {custom && (
          <NotificationSwitch
            label="访问认证"
            description="仅在自建服务器要求 HTTP Basic 认证时开启。"
            checked={basic}
            onChange={(on) =>
              edit({ auth: on ? 'basic' : 'none', auth_username: '', auth_password: '' })
            }
          />
        )}
        {basic && (
          <div className={css.grid}>
            {field('auth_username')}
            {field('auth_password')}
          </div>
        )}
      </FieldGroup>
      <label htmlFor="hh-bark-group">
        <span className={notifyCss.fieldLabel}>
          消息分组<span className={notifyCss.optionalTag}>选填</span>
        </span>
        <input
          id="hh-bark-group"
          type="text"
          autoComplete="off"
          placeholder="例如：火火投研"
          value={String(input.group ?? '')}
          onChange={(e) => edit({ group: e.target.value })}
          aria-describedby="hh-bark-group-hint"
        />
        <small id="hh-bark-group-hint">测试和正式提醒会归入同一个 Bark 分组。留空不分组。</small>
      </label>
      <NotificationSwitch
        label="推送加密"
        description={
          encrypted
            ? '标题、正文、分组和回访链接在发送前加密。服务器仍能看到设备密钥。'
            : '关闭时，Bark 服务器可以读取标题、正文、分组和回访链接。'
        }
        checked={encrypted}
        onChange={(on) => selectEncryption(on ? saved?.encryption || 'aes-256-gcm' : 'none')}
      />
      {!encrypted && saved?.encryption && (
        <p className={notifyCss.noticeBanner} data-tone="warn" role="status">
          保存后将删除加密密钥，后续推送内容不再加密。
        </p>
      )}
      {encrypted && (
        <>
          <div className={css.grid}>
            <label>
              <span className={notifyCss.fieldLabel}>加密算法</span>
              <Select
                aria-label="加密算法"
                value={bits}
                onChange={(e) => selectEncryption('aes-' + e.target.value + '-' + mode)}
              >
                <option value="128">AES-128</option>
                <option value="192">AES-192</option>
                <option value="256">AES-256</option>
              </Select>
            </label>
            <label>
              <span className={notifyCss.fieldLabel}>加密模式</span>
              <Select
                aria-label="加密模式"
                value={mode}
                onChange={(e) => selectEncryption('aes-' + bits + '-' + e.target.value)}
              >
                <option value="gcm">GCM（推荐）</option>
                <option value="cbc">CBC</option>
                <option value="ecb">ECB（仅兼容）</option>
              </Select>
            </label>
          </div>
          {field('encryption_key')}
          <p className={css.hint}>
            算法、模式和 {Number(bits) / 8} 位 ASCII 密钥须与 Bark App 一致。
            {mode === 'ecb'
              ? 'ECB 仅用于兼容旧配置，建议改用 GCM。'
              : '每条消息自动生成随机 IV，无需手动填写。'}
          </p>
        </>
      )}
      {typeof saved?.return_link_available === 'boolean' && (
        <p className={css.hint}>
          {saved.return_link_available
            ? '点击通知可回到对应事项，测试通知会打开「提醒方式」。'
            : '当前通知不含回访链接。请让部署者设置火火的 HTTPS 公开地址。'}
        </p>
      )}
    </>
  )
}
