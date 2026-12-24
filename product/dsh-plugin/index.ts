import { acquireRuntime } from './runtime.js'
import { installProductHost } from '../ui/host.js'
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-client-connection'
import '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-settings'

export const name = 'huohuo-dsh'
export const inject = ['connection', 'credentials', 'settings', 'sessionQuery', 'webServer', 'profileContext', 'llm', 'agentDefaultModel', 'workspaceRegistry', 'huohuoFiles']
export async function apply(ctx: Context) {
  // Report API differences without invoking the model or blocking other features.
  const required = {
    'connection.fetch.register': ctx.connection?.fetch?.register,
    'workspaceRegistry.initializeDefault': ctx.workspaceRegistry?.initializeDefault,
    'workspaceRegistry.list': ctx.workspaceRegistry?.list,
    'agentDefaultModel.currentSelection': ctx.agentDefaultModel?.currentSelection,
    'llm.resolveModelInfo': ctx.llm?.resolveModelInfo,
    'llm.prepareCall': ctx.llm?.prepareCall,
  }
  for (const [method, value] of Object.entries(required)) {
    if (typeof value !== 'function')
      console.warn(`[兼容性提示] 当前 DSH 未提供 ${method}，相关功能可能不可用。`)
  }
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
