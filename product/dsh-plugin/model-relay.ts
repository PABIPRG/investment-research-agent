/** SDK transport only; model configuration and credentials stay inside the DSH host. */
import { LlmAdapter, LlmError, type GenerateOptions, type StreamChunk, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { decodeModelStream, relayErrors } from './model-wire.js'

export class HostModelAdapter extends LlmAdapter {
  constructor(private endpoint: string, private capability: string) { super() }
  providerRetryPolicy() { return { mode: 'normal' as const, maxRetries: 0, retryableCodes: [], initialDelayMs: 500, maxDelayMs: 500, jitterRatio: 0 } }
  private async request(path: string, body: unknown, signal?: AbortSignal) {
    const url = new URL(this.endpoint)
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new LlmError(relayErrors.RELAY_FORBIDDEN, 'RELAY_FORBIDDEN')
    const response = await fetch(new URL(path, url), { method: 'POST', signal, redirect: 'error',
      headers: { Authorization: `Bearer ${this.capability}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!response.ok) {
      const error = await response.json().catch(() => ({ code: 'RELAY_FORBIDDEN' }))
      const code = typeof error?.code === 'string' && Object.hasOwn(relayErrors, error.code) ? error.code : 'MODEL_ERROR'
      throw new LlmError(relayErrors[code], code)
    }
    return response
  }
  async resolveModel(_provider: string, _model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return (await this.request('info', {}, signal)).json()
  }
  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const { signal, ...request } = options
    const response = await this.request('stream', request, signal)
    if (!response.body) throw new LlmError(relayErrors.RELAY_PROTOCOL, 'RELAY_PROTOCOL')
    yield* decodeModelStream(response.body)
  }
}
export const inject = ['llm']
export function apply(ctx: Context) {
  ctx.llm.registerAdapter(['huohuo-host'], new HostModelAdapter(process.env.HUOHUO_MODEL_RELAY!, process.env.HUOHUO_MODEL_CAPABILITY!))
}
