/** 确定性失败诊断回放；真实 DSH loader/Tool/HTTP，绝不运行真实研究。 */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  assert.ok(process.env.HUOHUO_SKILLS_PROOF)
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '失败分支合成回放', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '失败分支合成回放', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '失败处理合成验收'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'user')
        const input = options.messages[start]?.content.filter(b => b.type === 'text').map(b => b.text).join('') || ''
        const mid = [...input.matchAll(/MND_[a-f0-9]{32}/g)].at(-1)?.[0]
        const eid = [...input.matchAll(/(?:execution=|失败执行编号：)([a-f0-9-]{36})/g)].at(-1)?.[1]
        const recovery = /合成回放：重新建立研究基准/.test(input)
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const values = results.map(r => {
          try { return JSON.parse(r.content.filter(b => b.type === 'text').map(b => b.text).join('')) }
          catch { return undefined }
        })
        const sequence = recovery ? ['skill', 'get_mandate', 'manage_mandate', 'get_mandate'] : ['skill', 'get_mandate', 'get_research', 'research_events']
        if (mid && (eid || recovery) && results.length < sequence.length) {
          name = sequence[results.length]
          args = name === 'skill' ? { name: 'huohuo-mandates' } : name === 'get_mandate' ? { mandate_id: mid } : name === 'manage_mandate' ? {
            mandate_id: mid, action: 'retry_baseline', expected_revision: values[1].data.mandate.current_revision, expected_generation: values[1].data.generation,
          } : { execution_id: eid }
        } else if (mid && recovery) {
          text = values[2]?.saved === false ? '【合成验收】已取消，未提交恢复操作。' : values[2]?.ok ? '【合成验收】恢复命令已接受，尚未代表研究完成；请查看委托的新执行。' : '【合成验收】恢复未完成，请核对最新记录。'
        } else if (mid && eid) {
          const current = values[1]?.data, h = current?.failure_handling
          text = '【受控模型，合成验收】已通过工具读取最新委托、这次执行和事件记录。' +
            (h ? `${h.reason}。${h.impact}${h.next_step}` : '这次失败仍保留在历史中；当前已无对应的未处理失败。') +
            ' 本次只核对原因，没有重试、修改约定或发送通知。'
        } else text = '【受控模型】请从失败事项的“让火火帮我处理”带入具体记录；本环境不支持真实研究。'
        await appendFile(process.env.HUOHUO_SKILLS_PROOF!, JSON.stringify({ case: 'failure-diagnosis', call: name || null, mandate: mid, execution: eid, status: name ? 'stepping' : 'completed' }) + '\n')
      }
      if (name) {
        const id = ToolCallId('failure-' + crypto.randomUUID()), argumentsText = JSON.stringify(args)
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsText }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsText } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }; return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], new Fixture())
}
