/** Exercises the real DSH tools and native confirmations in an isolated smoke workspace. */
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
export const inject = ['llm']
export function apply(ctx: Context) {
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], createSourceAdapter())
}
export function createSourceAdapter() {
  assert.ok(process.env.HUOHUO_SKILLS_PROOF)
  class Fixture extends LlmAdapter {
    async listModels(provider: string) {
      return [{provider,id:'controlled',name:'连接回放',inputModalities:['text' as const, 'image' as const]}]
    }
    async resolveModel(provider: string, id: string) {
      return {provider,id,name:'连接回放',inputModalities:['text' as const, 'image' as const],context:{contextWindow:128000},defaultMaxTokens:2048}
    }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '连接回放'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'user')
        const prompt = JSON.stringify(options.messages[start]?.content ?? '')
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const value = (n:number) => JSON.parse(results[n].content.filter(b=>b.type==='text').map(b=>b.text).join(''))
        if (prompt.includes('对话提醒回放')) {
          if (prompt.includes('附图')) assert.ok(options.messages[start].content.some(part=>part.type==='image'))
          const away = prompt.includes('离开页面')
          if (results.length < 2) {
            name='ask_user_question'
            args={timeout:away ? 3 : -1,questions:[{
              id:'watchlist',header:'合成自选',question:results.length?'确认自选变更？':'怎样更新自选？',
              options:[{label:'保留原有自选',description:'仅验证答题，不写入自选。'},
                       {label:'取消更新',description:'不作修改。'}],
            }]}
          } else text=away?'本次合成问题可稍后回答。':'已收到两次回答，本次回放没有修改自选。'
        } else if (prompt.includes('BaoStock 的 600519 在 2025-01-02 更正成交量')) {
          if (!results.length) {
            name='read_data_sources'
            args={view:'revision',provider_id:'baostock',market:'CN',symbol:'600519',
              trade_date:'2025-01-02',field:'volume'}
          } else {
            const result=value(0).data
            assert.equal(result.used,3)
            assert.equal(result.possible,1)
            assert.equal(result.incomplete,false)
            assert.equal(result.items.filter((i:any)=>i.kind==='delivery').length,1)
            assert.ok(!/资料筛选日报|PRIVATE|reference_json|workspace/.test(JSON.stringify(result)))
            text='已核对成交量使用记录，找到一份使用过筛选条件的报告，另有一项旧记录无法确定。'
          }
        } else if (prompt.includes('北交所对话授权回放')) {
          if (!results.length) {
            name='manage_data_sources'
            args={action:'grant_chat',provider_id:'sina_tencent',market:'BSE',
              capability:'daily_ohlcv',upstream:'tencent'}
          } else {
            const r=value(0)
            text=r.saved===false?'已取消北交所对话授权':
              r.data?.status==='committed' && r.data.operation==='grant_chat'
                ? '已收到北交所对话授权回执' : '北交所对话授权结果待核对'
          }
        } else if (prompt.includes('批量屏蔽来源回放')) {
          if (!results.length) {
            name='manage_data_sources'
            args={action:'upstream',upstreams:['cninfo','cls'],enabled:false}
          } else {
            const receipt=value(0)
            text=receipt.saved===false?'回放已取消批量屏蔽':
              receipt.ok && receipt.data.result.count===2?'回放已屏蔽两个来源':'回放需要核对来源'
          }
        } else if (prompt.includes('模拟起点回放')) {
          if (!results.length) name='read_strategy_records'
          else if (results.length===1) {
            const {id,revision}=value(0).strategies.find((s:any)=>s.name==='换源演练')
            name='manage_strategy'
            args={action:'shadow',payload:{strategy_id:id,revision}}
          } else {
            const receipt=value(1)
            if (receipt.status==='cancelled') text='已取消本次模拟'
            else {
              assert.equal(receipt.run?.status,'completed')
              assert.equal(receipt.source_status,'local_only')
              assert.equal(receipt.snapshot,undefined)
              text='模拟已执行，运行结果仅供本地查看'
            }
          }
        } else if (prompt.includes('约定回放')) {
          if (!results.length) {
            name='read_data_sources'
            args={view:'agreements'}
          } else if(results.length===1){
            const t=value(0).data.targets.find((item:any)=>item.name==='合成到价提醒')
            const bindings=t.needs.filter((n:any)=>n.required).map((n:any)=>{
              const route=n.options.find((item:any)=>item.name==='聊天账户'&&item.available)
              const {connection_id,upstream,revision}=route
              return {key:n.key,primary:{connection_id,upstream,revision}}
            })
            assert.equal(bindings.length,2)
            name='manage_data_sources'
            args={action:'bind',target:t.key,bindings}
          } else {
            const r=value(1)
            text=r.saved===false?'未变更原约定':r.data?.status==='committed'?
              '已收到约定回执第 '+r.data.items[0].agreement_version+' 版':'等待核对约定'
          }
        } else if(prompt.includes('联合移除回放')) {
          if(!results.length)name='read_data_sources'
          else if(results.length===1){
            const account=value(0).data.providers.find((i:any)=>i.display_name==='聊天账户')
            name='read_data_sources'
            args={view:'impact',provider_id:account.connection_id}
          }else if(results.length===2){
            const impact=value(1).data
            assert.equal(impact.items.length,2)
            const choices=impact.items.sort((a:any,b:any)=>a.kind.localeCompare(b.kind))
              .map((i:any)=>({target:i.key,action:i.kind==='strategy'?'delete':'end'}))
            name='manage_data_sources'
            args={action:'remove',provider_id:impact.connection_id,choices}
          }else{
            const r=value(2)
            text=r.saved===false?'联合移除已取消':r.data?.removed&&r.data?.items?.length===2&&
              r.data.items.some((i:any)=>i.snapshot_saved)?'已收到两项处理回执及删除快照':'等待核对移除'
          }
        } else if (!results.length) name = 'read_data_sources'
        else {
          const data = value(0).data
          const item = data?.providers.find((p:any)=>p.display_name==='验证账户')
          if (!item) text='未读到验证账户'
          else if (prompt.includes('停用') && results.length===1) {
            name='manage_data_sources'
            args={action:'update_preferences',provider_id:item.connection_id,enabled:false}
          } else if (prompt.includes('检测') && results.length===1) {
            name='manage_data_sources'
            args={action:'test_connection',provider_id:'sina_tencent',market:'CN',capability:'quote_snapshot',upstream:'sina'}
          } else if (results.length>1) {
            const response=value(1)
            text=response.saved===false?'回放已取消操作':response.data?.result?.status==='verified'?
              '回放已验证行情样本':response.ok?'回放已停用验证账户':'回放操作待核对'
          } else {
            text='回放已读到验证账户，'+(item.enabled?'已启用':'已停用')+'，优先级 '+item.priority
          }
        }
      }
      if (name) {
        const id=ToolCallId('source-'+crypto.randomUUID()), payload=JSON.stringify(args)
        yield {type:'block-start',index:0,blockType:'tool-call'}
        yield {type:'tool-call-delta',index:0,id,name,argumentsDelta:payload}
        yield {type:'block-end',index:0,block:{type:'tool-call',id,name,arguments:payload}}
        yield {type:'finish',reason:{kind:'tool-calls'}}
      } else {
        yield {type:'block-start',index:0,blockType:'text'}
        yield {type:'text-delta',index:0,text}
        yield {type:'block-end',index:0,block:{type:'text',text}}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }
  }
  return new Fixture()
}
