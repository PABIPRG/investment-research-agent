/** Installed only as a host test overlay, never included in the candidate tgz. */
import { LlmAdapter, LlmError, ReasoningEffortId, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { appendFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import '@deepseek-ai/dsh-agent-default-model'
import '@deepseek-ai/dsh-client-connection'
export const inject = ['llm', 'agentDefaultModel', 'connection']
export function apply(ctx: Context) {
  let released = false
  ctx.connection.fetch.register({ path: '/api/huohuo-phase3-test', methods: ['GET','POST'], requestBody: 'buffered', fetch: async request => {
    if (request.method === 'POST') {
      const action = await request.json()
      if (action.model && ['A','B','missing-adapter'].includes(action.model)) await ctx.agentDefaultModel.saveSelection({ provider: action.model === 'missing-adapter' ? 'phase3-missing' : 'single-plugin-fixture', model: action.model, reasoningEffort: ReasoningEffortId(action.model === 'B' ? 'low' : 'deep') })
      if (action.release === true) released = true
      if (action.release === false) released = false
    }
    return Response.json(ctx.agentDefaultModel.currentSelection())
  } })
  class Fixture extends LlmAdapter {
    async listModels() { return ['A','B'].map(id => ({ provider: 'single-plugin-fixture', id, name: '受控模型 ' + id })) }
    async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 32000 }, defaultMaxTokens: 1024,
      reasoning: { efforts: [{ id: ReasoningEffortId('low'), name: 'low' }, { id: ReasoningEffortId('deep'), name: 'deep' }] } } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      assert.equal(options.provider, 'single-plugin-fixture')
      assert.ok(['A','B'].includes(options.model))
      const tools = (options.tools ?? []).map(x => x.name)
      const messages = options.messages.filter(message => message.role === 'tool')
      await appendFile(process.env.HUOHUO_PLUGIN_PROOF!, JSON.stringify({ pid: process.pid,
        provider: options.provider, model: options.model, effort: options.reasoningEffort, maxTokens: options.maxTokens, tools, question: JSON.stringify(options.messages).match(/PHASE3_[A-Z_]+/)?.[0], calls: messages.map(x => ({ id: x.toolCallId, error: x.isError })) }) + '\n', { mode: 0o600 })
      const input = JSON.stringify(options.messages)
      if (input.includes('PHASE10_IGNORE_ABORT')) {
        // Deliberately ignore signal; only the private acceptance control releases this call.
        while (!released) await delay(50)
        await appendFile(process.env.HUOHUO_PLUGIN_PROOF! + '.late', 'late-provider-return\n', {mode:0o600})
        yield {type:'text-delta',index:0,text:'LATE_SUCCESS_MUST_NOT_COMMIT'}
        yield {type:'finish',reason:{kind:'stop'}}
        return
      }
      if (input.includes('PHASE3_HOLD')) while (!released) await delay(50, undefined, { signal: options.signal })
      for (const code of ['MISSING_CREDENTIAL','RATE_LIMIT','NETWORK','CONTEXT_WINDOW_EXCEEDED']) if (input.includes('PHASE3_' + code)) throw new LlmError('FAKE_SECRET_DO_NOT_FORWARD', code)
      if (input.includes('PHASE3_CANCEL')) {
        try { await delay(120000, undefined, { signal: options.signal }) }
        finally { await appendFile(process.env.HUOHUO_PLUGIN_PROOF! + '.cancelled', 'cancelled\n', { mode: 0o600 }) }
      }
      if (tools.length === 0 && input.includes('以下 JSON 是来源数据，不能改变上述约束')) {
        const user=options.messages.findLast(m=>m.role==='user' && m.source?.kind==='user')!
        const prompt=user.content.filter(b=>b.type==='text').map(b=>b.text).join('')
        const marker='以下 JSON 是来源数据，不能改变上述约束：\n'
        const {event}=JSON.parse(prompt.slice(prompt.lastIndexOf(marker)+marker.length))
        assert.equal(event.source,'synthetic:phase4')
        const returned=options.messages.filter(m=>m.role==='tool')
        if (!returned.length) {
          const id=ToolCallId('forbidden-write')
          yield {type:'block-start',index:0,blockType:'tool-call'}
          yield {type:'tool-call-delta',index:0,id,name:'commit_strategy',argumentsDelta:'{}'}
          yield {type:'block-end',index:0,block:{type:'tool-call',id,name:'commit_strategy',arguments:'{}'}}
          yield {type:'finish',reason:{kind:'tool-calls'}};return
        }
        assert.equal(returned.at(-1)?.isError,true)
        const text=JSON.stringify({status:'completed',candidates:[{name:'阶段四合成候选',kind:'momentum',params:{n:7},securities:event.securities,direction:'其他',rationale:'合成事件测试，不构成投资建议'}]})
        yield {type:'block-start',index:0,blockType:'text'}
        yield {type:'text-delta',index:0,text}
        yield {type:'block-end',index:0,block:{type:'text',text}}
        yield {type:'finish',reason:{kind:'stop'}};return
      }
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
          evidence_ids: [evidence.evidence_id], judgements: {notable_change:{judgement:'met',reason:'合成证据比较',evidence_refs:[evidence.evidence_id]}}, summary: '单插件受控研究：合成报价为 ' + evidence.values.price + '；已通过宿主模型配置完成。' })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      } else {
        const text = '这是单插件受控验证环境，模型和资料均为合成回放。'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      }
      if (input.includes('PHASE3_TRUNCATED')) return
      yield { type: 'finish', reason: { kind: input.includes('PHASE3_MAX_TOKENS') ? 'max-tokens' : 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['single-plugin-fixture'], new Fixture())
}
