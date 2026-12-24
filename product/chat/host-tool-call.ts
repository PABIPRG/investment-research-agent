import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

type Result = { isError: boolean; value?: unknown }
type HostTools =
  | { execute(input: ToolExecutionInput): Promise<Result> }
  | (({ setExecutor: unknown } | { setRoot: unknown }) & {
      execute(input: Pick<ToolExecutionInput, 'agent' | 'signal'> & {
        calls: { type: 'tool-call'; id: ToolCallId; name: string; arguments: string }[]
      }): Promise<{ results: { callId: ToolCallId; result: Result }[] }>
    })

/** Dispatch once. Retrying an uncertain response on the other API can submit a second answer. */
export async function executeHostTool(ctx: Context, input: ToolExecutionInput): Promise<unknown> {
  const tools = ctx.tools as unknown as HostTools
  const { agent, signal, name, callId } = input
  signal.throwIfAborted()
  let result: Result | undefined
  // DSH 0.2.2 uses a batch executor. 0.3.0 exposes the same contract via the root registry.
  if ('setExecutor' in tools || 'setRoot' in tools) {
    const batch = await tools.execute({
      agent, signal,
      calls: [{ type: 'tool-call', name, id: callId, arguments: JSON.stringify(input.arguments) }],
    })
    const rows = batch?.results
    if (Array.isArray(rows) && rows.length === 1 && rows[0]?.callId === callId)
      result = rows[0].result
  } else {
    // The legacy host also needs the original root and parent for nested questions.
    result = await tools.execute(input)
  }
  signal.throwIfAborted()
  return result?.isError === false ? result.value : undefined
}
