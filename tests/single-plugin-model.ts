/** Installed only as a host test overlay, never included in the candidate tgz. */
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { appendFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
export const inject = ['llm']
export function controlledResearchAdapter(model = 'controlled-host') {
  class Fixture extends LlmAdapter {
    async listModels() { return [{ provider: 'single-plugin-fixture', id: 'controlled-host', name: '单插件受控验证' }] }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      assert.equal(options.provider, 'single-plugin-fixture')
      assert.equal(options.model, model)
      const tools = (options.tools ?? []).map(x => x.name)
      const messages = options.messages.filter(message => message.role === 'tool')
      await appendFile(process.env.HUOHUO_PLUGIN_PROOF!, JSON.stringify({ pid: process.pid,
        provider: options.provider, model: options.model, tools, calls: messages.map(x => ({ id: x.toolCallId, error: x.isError })) }) + '\n', { mode: 0o600 })
      if (tools.length === 1 && tools[0] === 'read_security_snapshot') {
        if (JSON.stringify(options.messages).includes('SPIKE_HOLD_UNTIL_STOP')) {
          await appendFile(process.env.HUOHUO_PLUGIN_PROOF! + '.held', 'entered\n', { mode: 0o600 })
          await delay(120000, undefined, { signal: options.signal })
        }
        assert.ok(JSON.stringify(options.messages).includes('HUOHUO_BOUNDED_QUOTE_V1'))
        const blocked = ['bash', 'web_fetch', 'subagent', 'write']
        for (const message of messages) if (blocked.includes(String(message.toolCallId))) assert.equal(message.isError, true)
        if (messages.length < blocked.length + 1) {
          const name = blocked[messages.length] ?? 'read_security_snapshot', id = ToolCallId(name)
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: '{}' }
          yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: '{}' } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
        }
        const last = messages.at(-1)!
        assert.notEqual(last.isError, true)
        const evidence = JSON.parse(last.content.filter(x => x.type === 'text').map(x => x.text).join(''))
        const text = JSON.stringify({ status: 'succeeded', execution_id: evidence.execution_id, scope: evidence.scope,
          evidence_ids: [evidence.evidence_id], summary: '单插件受控研究：合成报价为 ' + evidence.values.price + '；已通过宿主模型配置完成。' })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      } else {
        const text = '这是单插件受控验证环境，模型和资料均为合成回放。'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  return new Fixture()
}
export function apply(ctx: Context) {
  ctx.llm.registerAdapter(['single-plugin-fixture'], controlledResearchAdapter())
}
