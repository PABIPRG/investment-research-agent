import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-settings'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import '@deepseek-ai/dsh-app-boot'
import type { Binding } from './connection.js'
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
  'settings', 'profileContext',
]
export async function apply(ctx: Context) {
  const root = join(ctx.profileContext.dir, 'huohuo-data')
  installChatGuard(
    ctx,
    allowedChatToolNames,
    chatSkillNames,
  )
  await installChatCapabilities(
    ctx,
    async () => {
      const owner = JSON.parse(await readFile(join(root, 'runtime-owner.lock'), 'utf8'))
      if (owner.pid !== process.pid) throw Error('当前 DSH 不是此火火业务目录的运行所有者')
      const state = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
      if (state.status !== 'ready') throw Error('火火业务组件尚未就绪')
      const config = JSON.parse(await readFile(join(root, 'instance.json'), 'utf8'))
      const value = { api: `http://127.0.0.1:${config.port}`, token: config.user_token, principal: config.principal, instanceDirectory: root }
      const web = ctx.get('webApp' as any) as { getAdvertisedUrl(): string } | undefined
      return value ? { ...value, webOrigin: web?.getAdvertisedUrl() } : undefined
    },
    fileURLToPath(new URL('./skills/', import.meta.url)),
    {
      present: (result, value) => {
        const target = value as Binding
        return fenceEvidenceLinks(result, target.principal)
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
