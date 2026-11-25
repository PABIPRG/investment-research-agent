import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-agent'
import '@deepseek-ai/dsh-tools'
import { allowedChatToolNames } from './tools.js'
import { chatSkillNames } from './policy.js'
export const inject = ['tools']
export function installChatGuard(
  ctx: Context,
  allowed: readonly string[] = allowedChatToolNames,
  skills: readonly string[] = chatSkillNames,
): void {
  ctx.tools.guard((exec) => {
    if (!allowed.includes(exec.name)) return 'HUOHUO_CHAT_TOOL_NOT_ALLOWED'
    if (exec.name === 'skill') {
      const args = exec.arguments as { name?: unknown } | undefined
      if (!args || Object.keys(args).join(',') !== 'name' || !skills.includes(args.name as string))
        return 'HUOHUO_CHAT_SKILL_NOT_ALLOWED'
    }
    return undefined
  })
  ctx.on('agent/created', ({ agent }) => {
    agent.ctx.tools.restrict({ allow: [...allowed] })
    return undefined
  })
}

export function apply(ctx: Context): void {
  installChatGuard(ctx)
}
