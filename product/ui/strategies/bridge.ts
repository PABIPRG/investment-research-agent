import { STRATEGY_EXECUTION_TIMEOUT_MS } from '../../strategy-limits.js'

/** Owner-authenticated transport, fixed commands and server-owned UI session. */
export const strategyPaths = [
  '/api/huohuo/strategies',
  '/api/huohuo/strategy-command',
  '/api/huohuo/strategy-plugins',
  '/api/huohuo/strategy-plugin-command',
]

/** 策略包命令白名单；安装体上限与 sidecar 安装管线限额对齐。 */
const PLUGIN_OPERATIONS = ['preview-install', 'install', 'status', 'uninstall', 'export']
const PLUGIN_INSTALL_LIMIT_BYTES = 3_200_000
const PLUGIN_COMMAND_LIMIT_BYTES = 20_000

export function createStrategyBridge(address: string, token: string) {
  const base = new URL(address)
  if (
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    !base.port ||
    base.pathname !== '/' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !token
  )
    throw Error('策略 API 配置无效')
  return async (request: Request): Promise<Response> => {
    // 策略包路由额外携带 nosniff；既有两条路由的响应头保持原样。
    const reply = (status: number, value: unknown, plugin = false) =>
      Response.json(value, {
        status,
        headers: plugin
          ? { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
          : { 'Cache-Control': 'no-store' },
      })
    const url = new URL(request.url)
    let path = '/strategies',
      body: any,
      pluginRoute = false,
      timeout = 15000
    if (request.method === 'GET' && url.pathname === strategyPaths[0] && !url.search) {
    } else if (
      request.method === 'POST' &&
      [strategyPaths[0], strategyPaths[1]].includes(url.pathname) &&
      !url.search
    ) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
        return reply(400, { detail: '需要 JSON 请求' })
      const raw = await request.text()
      if (raw.length > 20000) return reply(400, { detail: '请求过大' })
      try {
        body = JSON.parse(raw)
      } catch {
        return reply(400, { detail: '请求格式无效' })
      }
      if (url.pathname === strategyPaths[0]) {
        if (
          !body ||
          typeof body.strategy_id !== 'string' ||
          !body.strategy_id ||
          !Number.isSafeInteger(body.evolution_page) ||
          body.evolution_page < 1 ||
          ('changes_only' in body && typeof body.changes_only !== 'boolean') ||
          Object.keys(body).some(
            (k) => !['strategy_id', 'evolution_page', 'changes_only'].includes(k),
          )
        )
          return reply(400, { detail: '进化记录查询条件无效' })
        path += '/query'
      } else {
        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          !['prepare', 'commit', 'cancel'].includes(body.operation) ||
          'session_id' in body
        )
          return reply(400, { detail: '操作无效' })
        const { operation, ...payload } = body
        path += '/' + operation
        body = operation === 'cancel' ? payload : { ...payload, session_id: 'ui-strategy-owner' }
        timeout = operation === 'commit' ? STRATEGY_EXECUTION_TIMEOUT_MS : 115000
      }
    } else if (request.method === 'GET' && url.pathname === strategyPaths[2] && !url.search) {
      path = '/strategies/plugins'
      pluginRoute = true
    } else if (request.method === 'POST' && url.pathname === strategyPaths[3] && !url.search) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
        return reply(400, { detail: '需要 JSON 请求' }, true)
      const raw = await request.text()
      const bytes = new TextEncoder().encode(raw).length
      if (bytes > PLUGIN_INSTALL_LIMIT_BYTES) return reply(400, { detail: '请求过大' }, true)
      let parsed: any
      try {
        parsed = JSON.parse(raw)
      } catch {
        return reply(400, { detail: '请求格式无效' }, true)
      }
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        !PLUGIN_OPERATIONS.includes(parsed.operation) ||
        'session_id' in parsed ||
        'principal' in parsed
      )
        return reply(400, { detail: '操作无效' }, true)
      const { operation, ...payload } = parsed
      if (
        operation !== 'preview-install' &&
        operation !== 'install' &&
        bytes > PLUGIN_COMMAND_LIMIT_BYTES
      )
        return reply(400, { detail: '请求过大' }, true)
      path = '/strategies/plugins/' + operation
      body = payload
      pluginRoute = true
      timeout = 60000
    } else return reply(405, { detail: '不支持的请求' }, pluginRoute)
    try {
      const r = await fetch(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...(!pluginRoute && { 'X-Huohuo-Strategy-View': 'summary' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]),
      })
      const raw = await r.text()
      if (raw.length > 4_000_000)
        return reply(502, { detail: '结果过大，请缩小查询范围' }, pluginRoute)
      return reply(r.status, JSON.parse(raw), pluginRoute)
    } catch {
      return reply(
        503,
        {
          detail:
            path === '/strategies/query'
              ? '进化记录暂时无法读取，请重试。'
              : body
                ? pluginRoute
                  ? '连接中断，本次安装或变更结果未知；请刷新策略包列表核对，勿重复提交。'
                  : '连接中断，本次操作可能已接受。请先刷新运行记录核对，勿重复提交。'
                : pluginRoute
                  ? '策略包目录暂时无法读取，请重试。'
                  : '策略记录暂时无法读取，请重试。',
        },
        pluginRoute,
      )
    }
  }
}
