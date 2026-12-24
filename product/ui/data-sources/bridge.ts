/** 固定资料源能力桥；页面不能提供 API URL、用户身份或操作会话。 */
import { createHash } from 'node:crypto'

export const dataSourcePaths = [
  '/api/huohuo/data-sources',
  '/api/huohuo/data-source-command',
  '/api/huohuo/data-plane',
  '/api/huohuo/data-plane-command',
]

const DATA_PLANE_OPERATIONS = new Set([
  'agreement',
  'connection',
  'preferences',
  'config',
  'test_connection',
  'register_custom',
  'delete_custom',
  'cache_invalidate',
])

const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

/** 只按白名单构造转发体；未知外层字段与身份字段绝不透传给 sidecar。 */
function dataPlaneForward(
  operation: string,
  body: Record<string, any>,
  session: string,
): { path: string; payload: unknown } | null {
  switch (operation) {
    case 'agreement': {
      const c = body.command
      if (
        !c ||
        typeof c !== 'object' ||
        Array.isArray(c) ||
        !['inventory', 'impact', 'revision', 'preview', 'commit', 'result'].includes(c.action) ||
        ['principal', 'profile', 'session_id', 'config', 'url', 'recipient'].some((key) => key in c)
      )
        return null
      return {
        path: '/data-plane/agreements',
        payload: ['inventory', 'impact', 'revision'].includes(c.action)
          ? c
          : { ...c, session_id: session },
      }
    }
    case 'connection': {
      const command = body.command
      if (
        !command ||
        typeof command !== 'object' ||
        Array.isArray(command) ||
        ['principal', 'profile', 'session_id', 'recipient', 'url'].some((key) => key in command) ||
        !['add', 'update', 'upstream', 'route', 'verify', 'remove'].includes(command.action) ||
        !nonEmpty(command.request_id)
      )
        return null
      return { path: '/data-plane/connections', payload: command }
    }
    case 'preferences':
      if (!Array.isArray(body.updates) || body.updates.length === 0) return null
      return { path: '/data-plane/preferences', payload: { updates: body.updates } }
    case 'config':
      if (
        !nonEmpty(body.provider_id) ||
        typeof body.patch !== 'object' ||
        body.patch === null ||
        Array.isArray(body.patch)
      )
        return null
      return {
        path: '/data-plane/config',
        payload: { provider_id: body.provider_id, patch: body.patch },
      }
    case 'test_connection':
      if (!nonEmpty(body.provider_id)) return null
      return { path: '/data-plane/test-connection', payload: { provider_id: body.provider_id } }
    case 'register_custom':
      return { path: '/data-plane/custom-providers', payload: body.spec ?? {} }
    case 'delete_custom':
      if (!nonEmpty(body.provider_id)) return null
      return {
        path: '/data-plane/custom-providers/delete',
        payload: { provider_id: body.provider_id },
      }
    case 'cache_invalidate': {
      if (!nonEmpty(body.symbol)) return null
      const payload: Record<string, unknown> = { symbol: body.symbol }
      if (typeof body.asset_class === 'string') payload.asset_class = body.asset_class
      if (typeof body.adjustment === 'string') payload.adjustment = body.adjustment
      return { path: '/data-plane/cache/invalidate', payload }
    }
    default:
      return null
  }
}

export function createDataSourceBridge(address: string, token: string) {
  const base = new URL(address)
  if (
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    !base.port ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    base.username ||
    base.password ||
    !token
  )
    throw Error('资料源 API 配置无效')
  return async (request: Request) => {
    const reply = (value: unknown, status = 200) =>
      Response.json(value, {
        status,
        headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      })
    const url = new URL(request.url)
    let path = '/industry-chain',
      body: any,
      timeout = 15000
    if (request.method === 'GET' && url.pathname === dataSourcePaths[0] && !url.search) {
      // 产业链图谱状态读取；保持既有行为。
    } else if (request.method === 'POST' && url.pathname === dataSourcePaths[1] && !url.search) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
        return reply({ error: '需要 JSON 请求' }, 400)
      const raw = await request.text()
      if (raw.length > 10000) return reply({ error: '请求过大' }, 400)
      try {
        body = JSON.parse(raw)
      } catch {
        return reply({ error: '请求格式无效' }, 400)
      }
      if (
        !body ||
        Array.isArray(body) ||
        !['prepare', 'commit', 'query'].includes(body.operation) ||
        'session_id' in body
      )
        return reply({ error: '操作无效' }, 400)
      const { operation, ...payload } = body
      if (
        operation === 'prepare' &&
        !['bootstrap', 'refresh', 'refresh_universe', 'delete'].includes(payload.action)
      )
        return reply({ error: '页面不能提交研报增量' }, 400)
      path += '/' + operation
      body = operation === 'query' ? payload : { ...payload, session_id: 'ui-data-sources-owner' }
      timeout = 300000
    } else if (request.method === 'GET' && url.pathname === dataSourcePaths[2] && !url.search) {
      path = '/data-plane/providers'
    } else if (request.method === 'POST' && url.pathname === dataSourcePaths[3] && !url.search) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
        return reply({ error: '需要 JSON 请求' }, 400)
      const raw = await request.text()
      const size = new TextEncoder().encode(raw).length
      if (size > 98000) return reply({ error: '请求过大' }, 400)
      let parsed: any
      try {
        parsed = JSON.parse(raw)
      } catch {
        return reply({ error: '请求格式无效' }, 400)
      }
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        'principal' in parsed ||
        'session_id' in parsed
      )
        return reply({ error: '操作无效' }, 400)
      if (typeof parsed.operation !== 'string' || !DATA_PLANE_OPERATIONS.has(parsed.operation))
        return reply({ error: '操作无效' }, 400)
      if (parsed.operation !== 'agreement' && size > 16384) return reply({ error: '请求过大' }, 400)
      const cookie = request.headers.get('cookie')?.trim()
      const session = cookie ? 'ui-source:' + createHash('sha256').update(cookie).digest('hex') : ''
      const forwarded = dataPlaneForward(parsed.operation, parsed, session)
      if (!forwarded) return reply({ error: '操作无效' }, 400)
      if (parsed.operation === 'agreement' && !session)
        return reply({ error: '网页认证已失效，请重新进入火火。' }, 401)
      path = forwarded.path
      body = forwarded.payload
      timeout = 60000
    } else return reply({ error: '请求不支持' }, 405)
    try {
      const r = await fetch(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]),
      })
      return reply(await r.json(), r.status)
    } catch {
      return reply(
        {
          error:
            body && !(path === '/data-plane/agreements' && body.action === 'revision')
              ? '连接中断，请先刷新资料源状态核对，不要重复提交。'
              : '资料源状态读取失败，请重试。',
        },
        503,
      )
    }
  }
}
