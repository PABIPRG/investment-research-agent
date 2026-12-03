import panel from '../shared/Panel.module.css'
import type { PushDevice } from './client.js'
import deviceCss from './WebPushDevices.module.css'
import css from './WebPushPanel.module.css'

export function WebPushDevices({
  devices,
  activeCount,
  currentHash,
  loading,
  busy,
  channelEnabled,
  globalEnabled,
  removeId,
  onTest,
  onSelectRemove,
  onConfirmRemove,
}: {
  devices: PushDevice[]
  activeCount: number
  currentHash: string
  loading: boolean
  busy: boolean
  channelEnabled: boolean
  globalEnabled: boolean
  removeId: string
  onTest(id: string): void
  onSelectRemove(id: string): void
  onConfirmRemove(device: PushDevice): void
}) {
  const testReason = !globalEnabled
    ? '需先开启提醒总开关'
    : !channelEnabled
      ? '开启浏览器推送渠道后可测试'
      : undefined

  return (
    <section className={css.section} aria-labelledby="hh-webpush-devices">
      <div className={css.sectionHead}>
        <div className={deviceCss.sectionTitle}>
          <h3 id="hh-webpush-devices">接收设备</h3>
          <span className={deviceCss.countPill}>{activeCount}</span>
        </div>
        {loading && devices.length > 0 && (
          <span className={deviceCss.syncHint} role="status">
            正在核对…
          </span>
        )}
      </div>

      {loading && !devices.length ? (
        <div className={deviceCss.emptyState} role="status">
          <strong>正在核对设备订阅…</strong>
          <span>请稍候，正在同步当前浏览器与已保存设备。</span>
        </div>
      ) : !devices.length ? (
        <div className={deviceCss.emptyState}>
          <strong>尚无设备订阅</strong>
          <span>启用上方「此浏览器」后，设备将显示在这里。</span>
        </div>
      ) : (
        <div className={deviceCss.deviceList}>
          {devices.map((device) => {
            const isActive = device.status === 'active'
            const confirming = removeId === device.id
            const badgeTone =
              device.status === 'active' ? 'active' : device.status === 'expired' ? 'warn' : 'muted'
            const badgeText =
              device.status === 'active'
                ? '已订阅'
                : device.status === 'expired'
                  ? '订阅已失效'
                  : '已移除'

            return (
              <article
                key={device.id}
                className={deviceCss.deviceCard}
                data-active={isActive ? 'true' : undefined}
                data-inactive={!isActive ? 'true' : undefined}
              >
                <div className={deviceCss.deviceHead}>
                  <div className={deviceCss.deviceTitle}>
                    <strong>{device.label}</strong>
                    {device.endpoint_hash === currentHash && (
                      <span className={deviceCss.currentTag}>此浏览器</span>
                    )}
                  </div>
                  <span className={panel.badge} data-tone={badgeTone}>
                    {badgeText}
                  </span>
                </div>
                <span className={deviceCss.deviceOrigin}>{device.origin}</span>
                {isActive && (
                  <div className={deviceCss.deviceFoot}>
                    {confirming ? (
                      <>
                        <span className={deviceCss.confirmHint}>移除后不再向此设备发送新提醒</span>
                        <div className={deviceCss.deviceActions}>
                          <button type="button" disabled={busy} onClick={() => onSelectRemove('')}>
                            取消
                          </button>
                          <button
                            type="button"
                            data-variant="danger"
                            disabled={busy}
                            onClick={() => onConfirmRemove(device)}
                          >
                            确认移除
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <span className={deviceCss.deviceHint}>
                          {testReason || '配置就绪，可发送测试'}
                        </span>
                        <div className={deviceCss.deviceActions}>
                          <button
                            type="button"
                            className={deviceCss.ghostBtn}
                            title={testReason}
                            disabled={busy || !!testReason}
                            onClick={() => onTest(device.id)}
                          >
                            测试此设备
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onSelectRemove(device.id)}
                          >
                            移除
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
