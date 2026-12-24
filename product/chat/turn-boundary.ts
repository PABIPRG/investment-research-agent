import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-agent-loop'

type Session = NonNullable<ToolRunContext['agent']>['session']
type Boundary = { lastTurn: number; openTurnStartSeq: number | null }

// DSH 新版在 agents 上提供轮次，旧版使用同一会话的 turnBoundary 投影。
export function turnBoundary(ctx: Context | undefined, session: Session) {
  const agents = ctx?.get?.('agents') as { turnBoundaryOf?(value: Session): Boundary } | undefined
  return agents?.turnBoundaryOf
    ? agents.turnBoundaryOf(session)
    : (ctx?.sessionProjections?.stateOf(session, 'turnBoundary') as Boundary | undefined)
}
