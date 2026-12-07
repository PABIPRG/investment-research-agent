import notifyCss from '../notifications/Editor.module.css'
import { UnsupportedPushServiceError } from './client.js'
import css from './WebPushPanel.module.css'

export function WebPushError({ error, close }: { error: string | Error; close(): void }) {
  if (!(error instanceof UnsupportedPushServiceError))
    return (
      <p role="alert" className={notifyCss.noticeBanner} data-tone="danger">
        {typeof error === 'string' ? error : error.message}
      </p>
    )
  return (
    <section role="alert" className={css.errorBox}>
      <strong>{error.message}</strong>
      <p>
        本次订阅未完成。请用 Chrome、Edge、Firefox 或 Safari
        打开火火的登录链接，再启用通知。也可以先使用应用内提醒。
      </p>
      <div className={css.errorActions}>
        <button type="button" onClick={close}>
          返回提醒方式
        </button>
      </div>
      <details>
        <summary>技术详情</summary>
        <p>推送服务：{error.hostname || '未能识别服务地址'}</p>
      </details>
    </section>
  )
}
