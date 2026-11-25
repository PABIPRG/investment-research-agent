import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

export interface ChatConnection {
  api: string
  token: string
  webOrigin?: string
}
export type ResolveChatConnection = () => Promise<ChatConnection | undefined>

/** Capture one verified connection for the whole call, including native confirmation. */
export function connectedTool(
  template: ToolDefinition,
  resolve: ResolveChatConnection,
  create: (connection: ChatConnection) => ToolDefinition,
  present: (result: unknown, connection: ChatConnection) => unknown = (value) => value,
): ToolDefinition {
  return {
    ...template,
    async execute(input, exec) {
      const connection = await resolve()
      if (!connection)
        return {
          ok: false,
          error: 'huohuo_not_connected',
          guidance:
            '尚未连接火火。请在 DSH 设置 → 火火连接中连接已启动的本机火火实例；本次未执行业务操作。',
        }
      return present(await create(connection).execute(input, exec), connection)
    },
  }
}
