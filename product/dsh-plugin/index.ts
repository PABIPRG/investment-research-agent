import { installProductHost } from '../ui/host.js'
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-connection'
import '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-settings'
import { ConnectionManager, ConnectionError, connectionScope } from './connection.js'

export const name = 'huohuo-dsh'
export const inject = ['connection', 'credentials', 'settings', 'sessionQuery', 'webServer']
export function connectionHandler(manager: ConnectionManager) {
  return async (request: Request) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    try {
      if (request.method === 'GET') return Response.json(await manager.status(), { headers })
      if (Number(request.headers.get('content-length') ?? 0) > 8192)
        throw new ConnectionError('连接请求过大。')
      const raw = await request.text()
      if (Buffer.byteLength(raw) > 8192) throw new ConnectionError('连接请求过大。')
      const input = JSON.parse(raw)
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new ConnectionError('连接参数无效。')
      const keys = Object.keys(input).sort().join(',')
      let result
      if (input.action === 'connect' && keys === 'action,instanceDirectory,revision')
        result = await manager.connect(input.instanceDirectory, input.revision)
      else if (input.action === 'pair' && keys === 'action,pairingLink,revision')
        result = await manager.pair(input.pairingLink, input.revision)
      else if (input.action === 'disconnect' && keys === 'action,revision')
        result = await manager.disconnect(input.revision)
      else if (input.action === 'open' && keys === 'action') result = await manager.openProduct()
      else throw new ConnectionError('不支持此连接操作。')
      return Response.json(result, { headers })
    } catch (error) {
      return Response.json(
        {
          error:
            error instanceof ConnectionError
              ? error.message
              : '连接配置无法核验，请检查实例目录；原连接保持不变。',
        },
        { status: error instanceof ConnectionError ? error.statusCode : 400, headers },
      )
    }
  }
}
export function apply(ctx: Context) {
  const manager = new ConnectionManager(ctx.credentials, ctx.settings.documentPath)
  ctx.effect(() => () => manager.dispose())
  installProductHost(ctx, async () => {
    const value = await manager.resolve()
    return value ? { ...value, scope: connectionScope(value) } : undefined
  }, {
    assets: new URL('./assets/', import.meta.url),
    notificationAssets: new URL('./notification-entry/', import.meta.url),
    skills: new URL('./skills/', import.meta.url),
    sharedInstance: true,
  })
  ctx.connection.fetch.register({
    path: '/api/huohuo-dsh/connection',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: connectionHandler(manager),
  })
}
