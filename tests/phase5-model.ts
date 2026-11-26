/** Native-chat scenario driver. Test overlay only; never packaged or a real model. */
import {LlmAdapter,ToolCallId,ReasoningEffortId,type GenerateOptions,type StreamChunk} from '@deepseek-ai/dsh-llm'
import type {Context} from '@deepseek-ai/cordis'
import {readFile,appendFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {createDeliverablesAdapter} from './deliverables-model.js'
import {controlledResearchAdapter} from './single-plugin-model.js'
export const inject=['llm']
export function apply(ctx:Context){
 const proof=process.env.HUOHUO_PLUGIN_PROOF!
 if(!proof?.includes('huohuo-plugin-phase5'))throw Error('Isolated phase-five root required')
 const delivery=createDeliverablesAdapter()
 const research=controlledResearchAdapter('A')
 const resolve=(value:any,results:any[]):any=>{
  if(typeof value==='string'&&/^\$\d+\./.test(value))return value.slice(1).split('.').reduce<any>((v,k)=>v?.[k],results)
  if(Array.isArray(value))return value.map(x=>resolve(x,results))
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,resolve(v,results)]))
  return value
 }
 class Fixture extends LlmAdapter{
  async listModels(){return [{provider:'single-plugin-fixture',id:'A',name:'阶段五受控模型'}]}
  async resolveModel(provider:string,id:string){return {provider,id,name:'阶段五受控模型',context:{contextWindow:64000},defaultMaxTokens:4096,reasoning:{efforts:[{id:ReasoningEffortId('deep'),name:'deep'}]}}}
  async *stream(options:GenerateOptions):AsyncIterable<StreamChunk>{
   if(options.tools?.length===1&&options.tools[0].name==='read_security_snapshot'){yield* research.stream(options);return}
   const start=options.messages.findLastIndex(m=>m.role==='user'&&m.source?.kind==='user')
   const input=start<0?'':JSON.stringify(options.messages[start].content)
   if(options.purpose!=='session-title'&&input.includes('交付回放')){yield* delivery.stream(options);return}
   const plans=JSON.parse(await readFile(join(dirname(proof),'chat-plans.json'),'utf8'))
   const scenario=Object.keys(plans).find(key=>input.includes('阶段五 '+key))
   const steps=plans[scenario??'']
   const messages=options.messages.slice(start+1).filter(m=>m.role==='tool'&&String(m.toolCallId).startsWith('phase5-'))
   const results=messages.map(m=>{const raw=m.content.filter(b=>b.type==='text').map(b=>b.text).join('');try{return JSON.parse(raw)}catch{return {ok:false,detail:raw}}})
   const failed=results.some(r=>r?.ok===false)
   await appendFile(proof,JSON.stringify({scenario,purpose:options.purpose,tools:options.tools?.map(t=>t.name),results,errors:messages.map(m=>m.role==='tool'&&m.isError)})+'\n',{mode:0o600})
   if(options.purpose!=='session-title'&&steps&&!failed&&results.length<steps.length){
    const step=steps[results.length],id=ToolCallId(`phase5-${start}-${results.length}`),args=JSON.stringify(resolve(step.args,results))
    yield {type:'block-start',index:0,blockType:'tool-call'}
    yield {type:'tool-call-delta',index:0,id,name:step.name,argumentsDelta:args}
    yield {type:'block-end',index:0,block:{type:'tool-call',id,name:step.name,arguments:args}}
    yield {type:'finish',reason:{kind:'tool-calls'}};return
   }
   const text=options.purpose==='session-title'?'阶段五受控验收':failed?'受控回放遇到工具拒绝，已停止后续步骤；请核对实际工具回执。':steps?`阶段五 ${scenario} 回放结束。实际保存与取消结果以工具回执和业务页面为准；全部为合成测试。`:'阶段五受控环境，只执行显式验收脚本；没有真实模型。'
   yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}
  }
 }
 ctx.llm.registerAdapter(['single-plugin-fixture'],new Fixture())
}
