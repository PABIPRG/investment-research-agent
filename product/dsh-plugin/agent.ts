import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-settings'
import { fileURLToPath } from 'node:url'
import { ConnectionManager, connectionScope, type Binding } from './connection.js'
import { installChatCapabilities } from '../chat/tools.js'
import { installChatGuard } from '../chat/guard.js'
import { allowedChatToolNames } from '../chat/tools.js'
import { chatSkillNames } from '../chat/policy.js'

export const inject = [
  'tools',
  'skills',
  'systemPrompt',
  'sessionProjections',
  'credentials',
  'settings',
]
export async function apply(ctx: Context) {
  const connection = new ConnectionManager(ctx.credentials, ctx.settings.documentPath)
  ctx.effect(() => () => connection.dispose())
  installChatGuard(
    ctx,
    allowedChatToolNames,
    chatSkillNames,
  )
  await installChatCapabilities(
    ctx,
    async () => {
      const value = await connection.resolve()
      const web = ctx.get('webApp' as any) as { getAdvertisedUrl(): string } | undefined
      return value ? { ...value, webOrigin: web?.getAdvertisedUrl() } : undefined
    },
    fileURLToPath(new URL('./skills/', import.meta.url)),
    {
      present: (result, value) => {
        const target = value as Binding
        if (
          target.serverEndpoint &&
          result &&
          typeof result === 'object' &&
          'navigation_required' in result &&
          result.navigation_required === true
        )
          return {
            ...result,
            guidance: '已连接服务器火火，可以在当前 DSH 对话中查询持仓、研究和委托。',
          }
        return fenceEvidenceLinks(result, connectionScope(target))
      },
    },
  )
}

export function fenceEvidenceLinks(value: unknown, scope: string): unknown {
  if (Array.isArray(value)) return value.map((item) => fenceEvidenceLinks(item, scope))
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (['href', 'download_url', 'metadata_url'].includes(key) && typeof item === 'string') {
        try {
          const url = new URL(item, 'http://127.0.0.1')
          if (['/api/huohuo/source-evidence', '/api/huohuo/deliverables/download'].includes(url.pathname)) {
            url.searchParams.set('huohuoInstance', scope)
            return [key, url.pathname + url.search]
          }
        } catch { /* Preserve non-URL text returned by a tool. */ }
      }
      return [key, fenceEvidenceLinks(item, scope)]
    }),
  )
}
