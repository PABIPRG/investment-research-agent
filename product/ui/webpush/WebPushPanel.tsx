import { useId } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import notifyCss from '../notifications/Editor.module.css'
import type { Config } from '../notifications/model.js'
import { NotificationTestDialog } from '../notifications/NotificationTestDialog.js'
import panel from '../shared/Panel.module.css'
import { useWebPush } from './useWebPush.js'
import { WebPushDevices } from './WebPushDevices.js'
import { WebPushError } from './WebPushError.js'
import css from './WebPushPanel.module.css'

export function WebPushPanel({
  config,
  close,
  saved,
  changed,
}: {
  config: Config
  close(): void
  saved(config: Config): void
  changed(): void
}) {
  const labelId = useId()
  const state = useWebPush(config, saved)
  const exit = () => {
    state.abortSubscription()
    close()
  }

  const active = state.devices.filter((device) => device.status === 'active')
  const registered = active.some((device) => device.endpoint_hash === state.current)
  const enabled = config.channels.includes('webpush')
  const toggleDisabled = state.busy || state.loading || (!enabled && !active.length)
  const switchDesc = enabled
    ? '已开启，关闭页面后仍可按提醒设置推送；点击通知可查看对应事项。'
    : active.length
      ? `已订阅 ${active.length} 台设备，开启后即可按全局提醒设置发送推送。`
      : '请先在下方启用此浏览器或订阅至少一台设备，即可开启此渠道。'
  const footerSummary = enabled
    ? `已启用 · ${active.length} 台有效设备`
    : active.length
      ? `已订阅 ${active.length} 台设备 · 渠道未启用`
      : '各项操作即时生效'

  const devices = (
    <DetailPanel
      compact
      title="浏览器推送"
      close={exit}
      footer={
        <div className={notifyCss.footerBar}>
          <span className={notifyCss.footerHint}>{footerSummary}</span>
          <div className={notifyCss.footerActions}>
            <button
              type="button"
              disabled={state.busy || state.loading}
              onClick={() => void state.refresh()}
            >
              {state.loading ? '刷新中…' : '刷新状态'}
            </button>
            <button type="button" disabled={state.busy} onClick={exit}>
              完成
            </button>
          </div>
        </div>
      }
    >
      <div className={notifyCss.editorForm}>
        {state.error && <WebPushError error={state.error} close={exit} />}
        {state.stage && (
          <div role="status" className={css.stageBanner}>
            <span className={css.stageCopy}>
              <span className={css.stageDot} aria-hidden="true" />
              <span>{state.stage}</span>
            </span>
            <button type="button" className={css.stageCancel} onClick={state.cancel}>
              取消等待
            </button>
          </div>
        )}
        {state.notice && (
          <p role="status" className={notifyCss.noticeBanner}>
            {state.notice}
          </p>
        )}

        <label
          className={notifyCss.switchCard}
          data-checked={enabled}
          data-disabled={toggleDisabled || undefined}
        >
          <span className={notifyCss.switchCopy}>
            <strong>启用浏览器推送提醒</strong>
            <span>{switchDesc}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className={notifyCss.switchInput}
            checked={enabled}
            disabled={toggleDisabled}
            onChange={() => void state.toggle()}
          />
        </label>

        {!config.enabled && (
          <p role="status" className={notifyCss.noticeBanner} data-tone="warn">
            提醒总开关当前关闭。开启本渠道后仍不会发送提醒，请在「提醒方式」开启总开关。
          </p>
        )}

        <section className={css.section} aria-labelledby="hh-webpush-current">
          <div className={css.sectionHead}>
            <h3 id="hh-webpush-current">此浏览器</h3>
            <span
              className={panel.badge}
              data-tone={registered ? (state.issue ? 'warn' : 'active') : 'muted'}
            >
              {registered ? (state.issue ? '订阅已保存 · 权限待处理' : '已订阅') : '未订阅'}
            </span>
          </div>
          {state.issue && (
            <p role="status" className={notifyCss.noticeBanner} data-tone="warn">
              {state.issue}
            </p>
          )}
          {registered ? (
            <p className={css.subscribedNote}>
              {state.issue
                ? '此浏览器已保存在接收列表中，但通知权限待处理。调整浏览器权限后请点击下方「刷新状态」。'
                : '此浏览器已加入接收列表，可在下方设备列表中发送测试或移除。'}
            </p>
          ) : (
            <div className={css.fieldStack}>
              <label htmlFor={labelId} className={css.fieldLabel}>
                <span>设备名称</span>
                <span className={css.fieldSub}>用于在接收列表中区分当前浏览器</span>
              </label>
              <div className={css.subscribeRow}>
                <input
                  id={labelId}
                  maxLength={80}
                  value={state.label}
                  placeholder="例如：我的浏览器"
                  disabled={state.busy}
                  onChange={(event) => state.setLabel(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !state.busy && !state.loading && !state.issue) {
                      event.preventDefault()
                      void state.subscribe()
                    }
                  }}
                />
                <button
                  type="button"
                  data-variant="primary"
                  className={css.subscribeBtn}
                  disabled={state.busy || state.loading || !!state.issue}
                  onClick={() => void state.subscribe()}
                >
                  {state.busy ? '正在启用…' : '启用此浏览器'}
                </button>
              </div>
            </div>
          )}
        </section>

        <WebPushDevices
          devices={state.devices}
          activeCount={active.length}
          currentHash={state.current}
          loading={state.loading}
          busy={state.busy}
          channelEnabled={enabled}
          globalEnabled={config.enabled}
          removeId={state.removeId}
          onTest={state.setTestId}
          onSelectRemove={state.setRemoveId}
          onConfirmRemove={(device) => void state.remove(device)}
        />

        <p className={css.footnote}>
          关闭页面后仍可接收。火火后台须保持运行，送达受设备、网络和系统通知设置影响。通知显示简短提示，点击后查看详情。
        </p>
      </div>
    </DetailPanel>
  )

  return (
    <>
      {devices}
      {state.testId && (
        <NotificationTestDialog
          channel="webpush"
          subscriptionId={state.testId}
          config={config}
          close={() => {
            state.setTestId('')
            void state.refresh()
          }}
          changed={changed}
        />
      )}
    </>
  )
}
