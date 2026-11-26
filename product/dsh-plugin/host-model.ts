import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { LlmError, type LlmRuntime, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import { failureChunk, safeFailure } from './model-wire.js'
import { modelWait, modelChunks } from './model-wait.js'

type Grant = { selection: ModelSelection; tools: ReadonlySet<string>; controller: AbortController; busy: boolean; calls: number; expires: number; attemptId: string; release: () => void; failed: (error: unknown) => void }
export class HostModelBridge {
  private server = createServer((req, res) => { void this.handle(req, res) })
  private grants = new Map<string, Grant>()
  url = ''
  constructor(private host: Pick<LlmRuntime, 'resolveModelInfo' | 'prepareCall'>,
    private currentSelection: () => ModelSelection,
    private observe: (event: Record<string, unknown>) => void = () => {},
    private limits = { callMs: 60_000, grantMs: 130_000, maxCalls: 64 }) {}
  async listen() {
    await new Promise<void>((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve) })
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}/`
  }
  grant(attemptId: string, tools: readonly string[], parent: AbortSignal) {
    // This API returns detached values in rc.2. Copy again to make ownership explicit.
    let selection: ModelSelection
    try { selection = Object.freeze({ ...this.currentSelection() }) }
    catch { selection = { provider: '', model: '' } }
    let failure: ReturnType<typeof safeFailure> | undefined
    const token = randomBytes(32).toString('base64url'), controller = new AbortController()
    const release = () => { controller.abort(); this.grants.delete(token); parent.removeEventListener('abort', release); clearTimeout(timer) }
    const timer = setTimeout(release, this.limits.grantMs); timer.unref()
    this.grants.set(token, { selection, tools: new Set(tools), controller, busy: false, calls: 0, expires: Date.now() + this.limits.grantMs, attemptId, release, failed: error => { failure = Object.freeze(safeFailure(error)) } })
    parent.addEventListener('abort', release, { once: true }); if (parent.aborted) release()
    return { token, selection, release, failure: () => failure }
  }
  private async handle(req: IncomingMessage, res: ServerResponse) {
    const grant = this.grants.get(req.headers.authorization?.replace(/^Bearer /, '') ?? '')
    if (!grant || grant.controller.signal.aborted || Date.now() >= grant.expires || req.method !== 'POST' || !['/info','/stream'].includes(req.url ?? '')) { res.writeHead(403).end(); return }
    if (req.url === '/stream' && (grant.busy || ++grant.calls > this.limits.maxCalls)) { res.writeHead(409).end(); return }
    const streaming = req.url === '/stream'
    if (streaming) grant.busy = true
    const disconnected = new AbortController(), timeout = AbortSignal.timeout(this.limits.callMs)
    const signal = AbortSignal.any([grant.controller.signal, disconnected.signal, timeout])
    const closed = () => disconnected.abort()
    res.once('close', closed)
    const emit = (event: Record<string, unknown>) => { try { this.observe({ ...event, attempt_id: grant.attemptId, ...grant.selection }) } catch {} }
    const send = async (chunk: StreamChunk) => {
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' })
      if (!res.write(JSON.stringify({ type: 'chunk', chunk }) + '\n')) await once(res, 'drain', { signal })
    }
    try {
      if (!grant.selection.provider?.trim() || !grant.selection.model?.trim()) throw new LlmError('Host model bridge rejected request', 'NO_MODEL')
      let bytes = 0
      const body: Buffer[] = []
      const stopBody = () => { req.destroy() }
      signal.addEventListener('abort', stopBody, { once: true })
      try {
        for await (const chunk of modelChunks(req, signal)) { bytes += chunk.length; if (bytes > 2_000_000) throw new LlmError('Host model bridge rejected request', 'RELAY_FORBIDDEN'); body.push(chunk) }
      } finally { signal.removeEventListener('abort', stopBody) }
      // TCP chunks can split a UTF-8 character; decode only after bounded assembly.
      const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(body)))
      if (!streaming) {
        const info = await modelWait(() => this.host.resolveModelInfo(grant.selection.provider, grant.selection.model, signal), signal)
        // Adapter metadata is advisory; each dispatch independently binds its adapter generation.
        res.setHeader('Cache-Control', 'no-store')
        const { name, context, defaultMaxTokens, reasoning, inputModalities, systemPromptUpdate, toolUpdate } = info
        res.end(JSON.stringify({ name, context, defaultMaxTokens, reasoning, inputModalities, systemPromptUpdate, toolUpdate, provider: 'huohuo-host', id: 'selected',
          ...(info.reasoning && grant.selection.reasoningEffort ? { reasoning: { ...info.reasoning, defaultEffort: grant.selection.reasoningEffort } } : {}) }))
        return
      }
      if (!input || !Array.isArray(input.messages) || input.tools?.some((tool: any) => !grant.tools.has(tool.name))) throw new LlmError('Host model bridge rejected request', 'RELAY_FORBIDDEN')
      // Project only protocol fields. No caller-supplied provider, URL, credential or reasoning override.
      const { messages, system, tools, toolHistory, temperature, maxTokens, stop, sessionId, purpose } = input
      const projectedMessages = messages.map((message: any) => message.source?.kind === 'model' && message.source.provider === 'huohuo-host'
        ? { ...message, source: { ...message.source, provider: grant.selection.provider, model: grant.selection.model } } : message)
      const call = await modelWait(() => this.host.prepareCall({ temperature, maxTokens, stop, ...grant.selection }, signal), signal)
      emit({ kind: 'model.started' })
      let finish: StreamChunk | undefined
      for await (let chunk of modelChunks(call.stream({ messages: projectedMessages, system, tools, toolHistory, sessionId, purpose, ...call.config, signal } as GenerateOptions), signal)) {
        signal.throwIfAborted()
        if (finish) throw new LlmError('Host model bridge rejected request', 'RELAY_PROTOCOL')
        if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') chunk = failureChunk(chunk.reason.failure)
          finish = chunk
        } else await send(chunk)
      }
      if (!finish) throw new LlmError('Host model bridge rejected request', 'RELAY_PROTOCOL')
      await send(finish)
      res.end(JSON.stringify({ type: 'done' }) + '\n')
      emit({ kind: 'model.finished', reason: finish.type === 'finish' ? finish.reason : undefined })
      if (finish.type === 'finish' && ['error','aborted','max-tokens'].includes(finish.reason.kind)) grant.release()
    } catch (error) {
      const failure = timeout.aborted ? { code: 'TIMEOUT' } : signal.aborted ? { code: 'ABORTED' } : error
      grant.failed(failure)
      emit({ kind: 'model.failed', ...safeFailure(failure) })
      if (!res.destroyed) {
        if (streaming) { try { await send(failureChunk(failure)); res.end(JSON.stringify({ type: 'done' }) + '\n') } catch { res.destroy() } }
        else { res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(safeFailure(failure))) }
      }
      grant.release()
    } finally { res.removeListener('close', closed); if (streaming) grant.busy = false }
  }
  async close() {
    for (const grant of this.grants.values()) grant.release()
    this.grants.clear(); this.server.closeAllConnections()
    if (this.server.listening) await new Promise<void>(resolve => this.server.close(() => resolve()))
  }
}
