import { acquireRuntime } from './runtime.js'
import { installProductHost } from '../ui/host.js'
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-connection'
import '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-settings'

export const name = 'huohuo-dsh'
export const inject = ['connection', 'credentials', 'settings', 'sessionQuery', 'webServer', 'profileContext', 'llm', 'agentDefaultModel', 'workspaceRegistry', 'huohuoFiles']
export async function apply(ctx: Context) {
  const { runtime, release } = await acquireRuntime(ctx)
  ctx.effect(() => release)
  installProductHost(ctx, () => runtime.binding(), {
    assets: new URL('./assets/', import.meta.url),
    notificationAssets: new URL('./notification-entry/', import.meta.url),
    skills: new URL('./skills/', import.meta.url), sharedInstance: true,
  })
  ctx.connection.fetch.register({
    path: '/api/huohuo-dsh/connection', methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: async request => {
      const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      if (request.method === 'POST') {
        // JSON-only same-origin action; DSH owns session authentication.
        const origin = request.headers.get('origin')
        if ((origin && new URL(origin).host !== request.headers.get('host')) || !request.headers.get('content-type')?.startsWith('application/json')) return Response.json({ error: '请求来源无效。' }, { status: 403, headers })
        try {
          const body = await request.text()
          if (body.length > 100) throw Error('请求过大。')
          const input = JSON.parse(body)
          if (!input || Object.keys(input).join(',') !== 'action') throw Error('操作无效。')
          if (input.action === 'retry') await runtime.retry()
          else if (input.action === 'cancel') await runtime.cancelPreparation()
          else throw Error('操作无效。')
        } catch { return Response.json({ error: '当前状态不能执行此操作，请刷新状态后重试。' }, { status: 409, headers }) }
      }
      return Response.json({ ...runtime.state, scope: (await runtime.binding())?.scope }, { headers })
    },
  })
}
