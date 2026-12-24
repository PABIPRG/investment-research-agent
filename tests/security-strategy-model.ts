/** Real native tools and SQLite; fixture model, public frozen history, no worker. */
import assert from 'node:assert/strict'
import { appendFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '策略受控验收', inputModalities: ['text' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '策略受控验收', inputModalities: ['text' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name='',args:any={},text='策略受控验收'
      if(options.purpose!=='session-title') {
        const start=options.messages.findLastIndex(m=>m.role==='user'&&m.content.some(b=>b.type==='text'&&b.text.includes('策略回放 ')))
        assert.ok(start>=0,'输入“策略回放 创建 / 回测 / 查询 / 放量”')
        const q=options.messages[start].content.filter(b=>b.type==='text').map(b=>b.text).join('').split('策略回放 ')[1].trim()
        const results=options.messages.slice(start+1).filter(m=>m.role==='tool')
        const value=(i:number)=>JSON.parse(results[i].content.filter(b=>b.type==='text').map(b=>b.text).join(''))
        const step=results.length
        const create=['创建','放量'].includes(q)
        name=(create?['search_securities','manage_strategy','read_strategy_records']:q==='查询'?['read_strategy_records']:['read_strategy_records','manage_strategy','read_strategy_records'])[step]||''
        if(name==='search_securities')args={query:'513180'}
        if(name==='manage_strategy'&&create){
          const found=value(0);const s=(found.data?.candidates||found.candidates).find((x:any)=>x.code==='513180'&&x.kind==='fund')
          args={action:'create',payload:{name:q==='放量'?'聊天ETF放量单位验收':'聊天ETF动量验收',kind:q==='放量'?'volume_breakout':'momentum',params:{},direction:'其他',rationale:'受控模型与公开冻结行情；仅验证双入口确认与持久状态',
            securities:[{code:s.code,name:s.name,security:Object.fromEntries(['entity_id','instrument_key','identity_version'].map(k=>[k,s[k]]))}]}}
        }
        if(name==='manage_strategy'&&!create){
          const s=value(0).strategies.find((s:any)=>s.name===(q==='放量回测'?'聊天ETF放量单位验收':'聊天ETF动量验收'))
          assert.ok(s,'需先“策略回放 创建”')
          args={action:q==='影子'?'shadow':q==='演进'?'evolve':'backtest',payload:{strategy_id:s.id,revision:s.revision,start_date:'2026-08-01',end_date:'2026-11-30',costs:{commission_bps:5,slippage_bps:0,sell_tax_bps:0}}}
        }
        if(name==='manage_strategy' && ['影子','演进'].includes(q))args.payload={strategy_id:args.payload.strategy_id,revision:args.payload.revision}
        if(!name){
          const last=value(results.length-1)
          await appendFile(process.env.HUOHUO_SKILLS_PROOF!,JSON.stringify({q,session:options.sessionId,results:results.map((_,i)=>value(i))})+'\n')
          text='受控回放完成；模型与用户事实合成，行情是本任务已核的公开冻结快照。'+JSON.stringify({runs:last.runs?.map((r:any)=>({action:r.action,status:r.status,error:r.error})),strategies:last.strategies?.map((s:any)=>({name:s.name,revision:s.revision,version:s.definition_version,mode:s.backtest?.data_mode}))})
        }
      }
      if(name){const id=ToolCallId('strategy-'+crypto.randomUUID()),a=JSON.stringify(args);yield {type:'block-start',index:0,blockType:'tool-call'};yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:a};yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:a}};yield {type:'finish',reason:{kind:'tool-calls'}}}
      else{yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}}
    }
  }
  ctx.llm.registerAdapter(['huohuo-skills-fixture'],new Fixture())
}
