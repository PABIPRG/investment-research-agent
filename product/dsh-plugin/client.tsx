import { useEffect, useState } from 'react'
import type { DshUiContext } from '../ui/dsh-face.js'
import type { ConnectionStatus } from './connection.js'
import css from './client.module.css'
import { apply as installProductUi, inject as productInject } from '../ui/client.js'
import { setProductConnection } from '../ui/transport.js'
declare const __HUOHUO_PLUGIN_CSS__: string

async function request(body?: object) {
  const response = await fetch('api/huohuo-dsh/connection', {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || '火火连接暂时无法读取。')
  return result
}
function ConnectionPage({ start, close }: { start: () => void; close: () => void }) {
  const [state, setState] = useState<ConnectionStatus>(),
    [directory, setDirectory] = useState(''),
    [pairingLink, setPairingLink] = useState(''),
    [serverMode, setServerMode] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const refresh = async () => {
    setBusy(true)
    setError('')
    try {
      setState(await request())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void refresh()
  }, [])
  const command = async (action: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await request(
        action === 'open'
          ? { action }
          : {
              action,
              revision: state?.revision,
              ...(action === 'connect' ? { instanceDirectory: directory } : {}),
              ...(action === 'pair' ? { pairingLink: pairingLink.trim() } : {}),
            },
      )
      if (action === 'open') setNotice('已请求火火原进程打开认证页面。')
      else {
        setState(result)
        if (action === 'connect') setDirectory('')
        if (action === 'pair') setPairingLink('')
        window.location.reload()
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const label = {
    connected: '已连接',
    'not-configured': '尚未连接',
    unavailable: '火火暂时无法连接',
    unauthorized: '火火认证失败',
  }
  return (
    <section className={css.page} aria-label="火火连接">
      <h2>火火连接</h2>
      <p>连接正在本机或服务器上运行的火火，即可在 DSH 中查看持仓、研究和委托。</p>
      <div className={css.status} role="status">
        {state ? label[state.status] : busy ? '正在读取连接…' : '连接状态未读取'}
      </div>
      {state?.configured && (
        <p>
          当前实例：<span className={css.path}>{state.instanceDirectory ?? state.endpoint}</span>
        </p>
      )}
      {state?.status === 'unauthorized' && (
        <p>请核对正在运行的实例，然后重新连接。未重新提交任何业务操作。</p>
      )}
      {state?.status === 'unavailable' && <p>原连接已保留。启动火火后点击“检查连接”。</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void command(serverMode ? 'pair' : 'connect')
        }}
      >
        <fieldset className={css.modes} disabled={busy}>
          <legend>火火运行在哪里？</legend>
          <label>
            <input
              type="radio"
              name="huohuo-mode"
              checked={!serverMode}
              onChange={() => {
                setServerMode(false)
                setPairingLink('')
                setError('')
              }}
            />{' '}
            本机
          </label>
          <label>
            <input
              type="radio"
              name="huohuo-mode"
              checked={serverMode}
              onChange={() => {
                setServerMode(true)
                setError('')
              }}
            />{' '}
            服务器
          </label>
        </fieldset>
        {serverMode ? (
          <>
            <label htmlFor="huohuo-server-link">服务器配对链接</label>
            <input
              id="huohuo-server-link"
              type="password"
              value={pairingLink}
              disabled={busy}
              onChange={(e) => setPairingLink(e.target.value)}
              placeholder="粘贴服务器启动时显示的完整链接"
              autoComplete="off"
              spellCheck={false}
            />
            <p>首次配对后，DSH 会记住这台服务器。</p>
          </>
        ) : (
          <>
            <label htmlFor="huohuo-instance-directory">火火安装或实例目录</label>
            <input
              id="huohuo-instance-directory"
              value={directory}
              onChange={(e) => setDirectory(e.target.value)}
              disabled={busy}
              placeholder="填写本机安装目录的绝对路径"
              autoComplete="off"
              spellCheck={false}
            />
            <p>
              使用你自己安装的目录。凭据由程序读取并存入 DSH 凭据库，不会显示在页面或发送给模型。
            </p>
          </>
        )}
        <div className={css.actions}>
          <button
            type="submit"
            disabled={busy || !state || !(serverMode ? pairingLink.trim() : directory.trim())}
          >
            连接火火
          </button>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            检查连接
          </button>
        </div>
      </form>
      {state?.configured && (
        <div className={css.actions}>
          <button
            disabled={busy || state.status !== 'connected'}
            onClick={() => {
              start()
              close()
            }}
          >
            与火火对话
          </button>
          {state.instanceDirectory && (
            <button disabled={busy || !state.canOpen} onClick={() => void command('open')}>
              打开完整火火
            </button>
          )}
          <button disabled={busy} onClick={() => void command('disconnect')}>
            断开连接
          </button>
        </div>
      )}
      {state?.instanceDirectory && !state.canOpen && (
        <p>此实例不提供受管打开入口，请从原启动命令进入完整火火页面。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <p>仅火火 Agent 使用这些业务工具。断开或卸载插件会保留火火中的持仓、委托和历史记录。</p>
    </section>
  )
}
export const inject = productInject
export async function apply(ctx: DshUiContext) {
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = __HUOHUO_PLUGIN_CSS__
    document.head.append(style)
    return () => style.remove()
  })
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'huohuo-connection',
        order: 35,
        label: '火火连接',
        inject: () => ({
          start: () => ctx.uiWorkspace.startSession(undefined, { agentPreset: 'huohuo-dsh' }),
        }),
      },
      ConnectionPage as any,
    ),
  )
  const state: ConnectionStatus = await request()
  setProductConnection(state.scope ?? 'not-connected')
  installProductUi(ctx, { agentPreset: 'huohuo-dsh' })
}
