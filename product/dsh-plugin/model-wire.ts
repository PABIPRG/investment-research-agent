import { LlmError, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { safeFailure } from '../../distribution/model-failure.js'
export { relayErrors, safeFailure } from '../../distribution/model-failure.js'
// New DSH constructors take only built-in codes. Re-raise our own stable
// allowlisted failures through its adapter API when the host provides it.
export function relayError(code: string): LlmError {
  const failure = safeFailure({ code })
  const HostError = LlmError as {
    new (message: string, code: string): LlmError
    fromFailure?(value: typeof failure): LlmError
  }
  return HostError.fromFailure?.(failure) ?? new HostError(failure.message, failure.code)
}

export function failureChunk(error: unknown): StreamChunk {
  const failure = safeFailure(error)
  return { type: 'finish', reason: { kind: failure.code === 'ABORTED' ? 'aborted' : 'error', failure } }
}
/** A finish is withheld until an explicit end frame. EOF alone can never commit partial output. */
export async function* decodeModelStream(body: ReadableStream<Uint8Array>): AsyncIterable<StreamChunk> {
  const reader = body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '', finish: StreamChunk | undefined, total = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) throw relayError('RELAY_PROTOCOL')
      pending += decoder.decode(next.value, { stream: true }); total += next.value.length
      if (pending.length > 2_000_000 || total > 16_000_000) throw relayError('RELAY_PROTOCOL')
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        const frame = JSON.parse(pending.slice(0, end)); pending = pending.slice(end + 1)
        if (frame.type === 'done' && finish) { yield finish; return }
        const chunk = frame.chunk as StreamChunk
        if (frame.type !== 'chunk' || finish || !chunk || !['block-start','text-delta','reasoning-delta','tool-call-delta','block-end','usage','finish'].includes(chunk.type)) throw relayError('RELAY_PROTOCOL')
        if (chunk.type === 'finish') finish = chunk
        else yield chunk
      }
    }
  } catch (error) {
    if (error instanceof LlmError) throw error
    throw relayError('RELAY_PROTOCOL')
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}
