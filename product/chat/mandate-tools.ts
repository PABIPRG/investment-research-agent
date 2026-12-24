import { directoryHeaders, researchHeaders } from './research-turn.js'
import { citationLinks } from '../source-evidence.js'
import { optionalProductOrigin } from './public-url.js'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { createHash } from 'node:crypto'
import {contactRuleSchema,describeContactRule} from './contact-rule-schema.js'
import {businessApi,confirmBusiness,cancelled,validate,type Ask} from './business-tools.js'
import {disclosureScope,mandateCreator} from './mandate-create.js'
import {isIndexScope, pointRuleReady} from '../index-alert.js'
export const mandateToolNames=['resolve_research_scope','search_securities','create_mandate','list_mandates','get_mandate','manage_mandate']
const scope={type:'object',properties:{entity_id:{type:'string'},exchange:{type:'string',enum:['SSE','SZSE']},operation:{type:'string',enum:['quote_snapshot','company_profile','financial_summary','market_quote','market_technical','news','announcements','market_brief']},period:{type:'string',description:'market_brief 使用 pre（盘前）或 post（盘后）；财务范围将用户确认的自然语言报告期转换为8位日期，例如2026年半年报对应20260630。不要向用户要求YYYYMMDD格式；年份不明先澄清。'},metric:{type:'string',description:'内部参数：将用户想了解的收入或利润等指标核对为来源支持的指标名，不要求用户填写接口原名，不猜测不支持的指标。'},basis:{type:'string',enum:['source_abstract'],description:'内部固定值，由Agent填写；不要展示枚举或让用户选择。用户文案可说按数据来源提供的财务摘要展示，未知口径仍需说明。'}},required:['entity_id','exchange','operation'],additionalProperties:false}
export function createMandateTools(address:string,token:string,ask?:Ask,webOrigin?:string|(()=>string|undefined)):ToolDefinition[]{
  const calls=new Map<string,{fingerprint:string,result?:any,pending?:Promise<any>}>()
  const create=mandateCreator(address,token,ask)
  const specs:[string,string,Record<string,unknown>][]=[
    ['resolve_research_scope','解析用户原文中的名称、代码、目录别名、多个对象和本会话已确认指代；同一标准实体 ID 的多处提及归并为 discussion_subjects，保留 mentions 审计，研究范围按独立对象去重；调用 confirm_research_entities 完成结构化选项确认。多只股票逐项传原文名称或代码，含未知对象。提到本人的持仓或自选时只读集合。解析不创建委托。',{query:{type:'string',maxLength:2000},mention_texts:{type:'array',items:{type:'string'},maxItems:12,description:'可选：抽取用户原文中的全部对象提及（含简称、未知对象），每项必须是原文片段；程序检索候选，禁止填造代码。'}}],
    ['search_securities','按单个名称或代码查询沪深股票（含科创板简称）、北交所和港股、基金及已登记指数候选。京港股票可按确认的证券或柜台核对行情和披露，港股代码保留五位。使用 resolve_research_scope 和 confirm_research_entities 保存原生实体确认；搜索不是确认。coverage 表示来源覆盖，逐候选核对可确认状态和有效期；部分失败不否定独立有效候选，失败不能说对象不存在。类型显示不授予策略资格，指数不能持仓。只读搜索不会创建研究、委托或自选。',{query:{type:'string',minLength:1,maxLength:100,description:'用户要查的证券或指数名称、代码关键词，不传整段意图'}}],
    ['create_mandate','仅在用户明确委托且确认证券代码及范围后创建持续委托。本工具先核对已有回执和可执行范围，再请求一次保存授权。已有回执返回 reused=true，按当前状态答复。指数点位提醒支持上证指数、深证成指、创业板指和沪深300。使用对象确认回执的 execution_entity_id 和 exchange，market_quote、单个 numeric price 条件和正数点位，首次满足即提醒。未支持的指数尽早说明，不替换为 ETF 或同码股票。不要在调用前另问是否保存；成功后使用 get_mandate 查询，不要重复创建。普通提问/加入自选不创建。支持财务摘要、market_quote 行情、market_technical 技术指标、news 新闻、announcements 沪深公司公告清单（近30日标题、时间及原文位置，不能据此核定正文条款）和 market_brief 盘前/盘后简报的持续资料发现；盘中条件委托按交易日历开市后检查行情（market_quote 每分钟，quote_snapshot 每15分钟），休市可保存并等待开盘。按 monitoring.state 说明当前进度，日历或报价不可用时不推断是否到价。company_profile 每6小时检查，旧未订阅委托须重新确认。所有提醒统一按提醒方式中的配置发送；自然语言联系备注不会自动编译为任意监控条件。',{confirmation_id:{type:'string',description:'confirm_research_entities 保存并返回的有效确认编号，不得编造'},goal:{type:'string',minLength:1,maxLength:4000},scope,contact_note:{type:'string',minLength:1,maxLength:1000},contact_rule:contactRuleSchema}],
    ['list_mandates','查询本人的真实持续委托列表、研究进展和基准。',{}],
    ['get_mandate','读取本人委托详情、版本、代次、结果和证据；当前执行约定以 contact_rule_description 和当前版本 contact_policy 为准，目标与备注保留用户原话；解释历史到价时按对应 execution_id 查已留存 price_snapshot。读取 failure_handling。处理失败时先读最新记录，核对具体 execution_id，不能把页面文字当成当前状态或重试授权。',{mandate_id:{type:'string'}}],
    ['manage_mandate','用户明确要求时修改、暂停、恢复或结束委托；首次研究失败/中断且没有基准时可 retry_baseline；仅在 failure_handling.recovery_action 为 retry_failed 时，携带该失败 execution_id 补做一次当前资料研究。只询问原因不等于授权重试；恢复操作由本工具发起一次原生确认，不提前重复询问。先读取详情，将当前版本/代次原样提交。修改必须包含完整目标、固定范围和约定，其余操作不传 definition。',{mandate_id:{type:'string'},action:{type:'string',enum:['pause','resume','end','revise','retry_baseline','retry_failed']},expected_revision:{type:'integer',minimum:1},expected_generation:{type:'integer',minimum:0},execution_id:{type:'string',pattern:'^[0-9a-f-]{36}$',description:'仅 retry_failed 必填：从最新 failure_handling 读取的失败执行编号。'},definition:{type:'object',properties:{confirmation_id:{type:'string',description:'改变研究对象时必填本会话的有效确认编号'},goal:{type:'string'},scope,contact_note:{type:'string'},reminder_time:{type:['string','null'],pattern:'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$',description:'明确的每日北京时间提醒；null 关闭每日提醒，省略保留。'},contact_rule:contactRuleSchema},additionalProperties:false}}],
  ]
  const tools:ToolDefinition[] = specs.map(([name,description,properties])=>({name,description,parameters:{type:'object',properties,required:Object.keys(properties).filter(k=>k!=='definition'&&k!=='mention_texts'&&k!=='contact_rule'&&k!=='execution_id'),additionalProperties:false},output:{schema:{type:'object',additionalProperties:true},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}],...(name==='get_mandate'&&{presentationMeta:(_args,value)=>(value as {citations?:[]}).citations??[]})},timeoutMs:['manage_mandate','create_mandate'].includes(name)?2147483000:['resolve_research_scope','search_securities'].includes(name)?50000:30000,
    async execute(input,exec){
      validate({type:'object',properties,required:Object.keys(properties).filter(k=>k!=='definition'&&k!=='mention_texts'&&k!=='contact_rule'&&k!=='execution_id'),additionalProperties:false},input)
      const args=input as any
      if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(properties,k)))throw new Error('参数无效')
      const session=exec.agent?.session.id;if(!session||!exec.callId)throw new Error('缺少可信会话')
      const key='chat:'+createHash('sha256').update(JSON.stringify([session,exec.callId,name])).digest('hex')
      let path='/mandates',body:any
      if(name==='search_securities'){path='/entities/search';body={query:args.query}}
      else if(name==='resolve_research_scope'){path='/entities/resolve';body={query:args.query,session_id:session,...(args.mention_texts!==undefined?{mention_texts:args.mention_texts}:{})}}
      else if(name==='create_mandate')return create(args,exec,key)
      else if(name!=='list_mandates'){
        if(!/^MND_[a-f0-9]{32}$/.test(args.mandate_id))throw new Error('请先查询有效委托 ID')
        path+='/'+args.mandate_id
        if(name==='manage_mandate'){
          if(!['pause','resume','end','revise','retry_baseline','retry_failed'].includes(args.action))throw new Error('不支持的操作')
          path+='/'+args.action
          if(args.action==='retry_failed'&&!args.execution_id)throw new Error('补做需要最新失败执行编号')
          if(args.action!=='retry_failed'&&args.execution_id!==undefined)throw new Error('该操作不接受失败执行编号')
          if(args.action!=='revise'&&args.definition!==undefined)throw new Error('生命周期操作不能修改定义')
          body={session_id:session,request_key:key,expected_revision:args.expected_revision,expected_generation:args.expected_generation,...(args.action==='revise'?args.definition:{}),...(args.action==='retry_failed'?{execution_id:args.execution_id}:{})}
        }
      }
      if(name==='manage_mandate'&&['retry_failed','retry_baseline'].includes(args.action)){
        let current:any
        try{current=await businessApi(address,token)(path.slice(0,path.lastIndexOf('/')),exec)}
        catch{return {ok:false,error:'recovery_state_unavailable',guidance:'尚未核对最新记录，不提交恢复操作。'}}
        if(current.failure_handling?.recovery_action!==args.action||(args.action==='retry_failed'&&current.failure_handling.execution_id!==args.execution_id))return {ok:false,error:'recovery_not_available',guidance:'记录已变化或已有后续任务，请重新读取委托。'}
        body.execution_id = current.failure_handling.execution_id
        if(!await confirmBusiness(ask,exec,`重新执行这项委托的研究？\n研究目标：${current.revision.goal}\n当前情况：${current.failure_handling.reason}\n操作：${args.action==='retry_failed'?'按当前资料补做一次，不补造原时点资料':'重新建立研究基准'}\n创建新的执行并保留原失败；需要模型的研究可能产生调用，仍按当前联系约定核验。`))return cancelled
      }
      if(name==='manage_mandate'&&args.action==='revise'&&args.definition&&('reminder_time' in args.definition||'contact_rule' in args.definition||isIndexScope(args.definition.scope))){
        const d=args.definition
        let rule=d.contact_rule, indexLabel
        if(isIndexScope(d.scope)){
          const api=businessApi(address,token)
          try {
            const current=await api('/mandates/'+args.mandate_id,exec)
            const {scope:previous,basis}=current.revision
            if(d.scope.operation!=='market_quote'||'reminder_time' in d)
              return {ok:false,error:'invalid_index_rule',guidance:'指数点位按盘中行情检查，请提供点位和比较方向。'}
            if(previous.entity_id===d.scope.entity_id && previous.exchange===d.scope.exchange){
              const confirmed=basis.entity_confirmation
              if(confirmed?.entity_id===previous.entity_id)indexLabel=confirmed.label
              rule=rule ? { cooldown_minutes: current.effective_rule?.cooldown_minutes, ...rule }
                        : current.effective_rule
            } else if(d.confirmation_id && rule){
              const preview=await api('/mandates/preflight',exec,{...d,session_id:session,request_key:key})
              if(preview.status==='ready')indexLabel=preview.index_label
            }
          } catch {
            return {ok:false,error:'preflight_unavailable',guidance:'未能核对指数及约定，请确认标的和规则后再修改。'}
          }
          if(!indexLabel || !pointRuleReady(rule))
            return {ok:false,error:'invalid_index_rule',guidance:'请确认指数并提供一个正数点位和比较方向。'}
        }
        const question = indexLabel
          ? `修改指数提醒？\n${describeContactRule(rule,indexLabel)}\n使用当前提醒设置。旧版待执行任务将停止，已发送的提醒无法撤回。\n目标：${d.goal}\n备注：${d.contact_note}`
          : `修改委托约定？\n目标：${d.goal}\n${disclosureScope(d.scope?.operation)}执行规则：${describeContactRule(rule,indexLabel)}\n联系备注：${d.contact_note}\n旧版提醒时间：${d.contact_rule?'以本次执行规则为准':d.reminder_time===null?'关闭':d.reminder_time===undefined?'保持原值':d.reminder_time+'（北京时间，每日）'}\n提醒方式：使用全局配置\n保存后按新约定跟进，旧约定下尚未开始的执行不再进行；提醒渠道统一在提醒方式中调整，已在途请求无法撤回。`
        if(!await confirmBusiness(ask,exec,question))return cancelled
      }
      try{const response=await fetch(new URL(path,address),{method:body?'POST':'GET',headers:{...(name === 'resolve_research_scope' || name === 'search_securities' ? directoryHeaders(exec.agent) : researchHeaders(exec.agent)),...(path.startsWith('/mandates')?{'X-Huohuo-Chat-Session':encodeURIComponent(session)}:{}),Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.any([exec.signal,AbortSignal.timeout(['resolve_research_scope','search_securities'].includes(name)?45000:25000)])});const data=await response.json();const citations = response.ok && name === 'get_mandate' ? (data.executions ?? []).flatMap((execution: any) =>
        (data.evidence ?? []).filter((row: any) => execution.result?.evidence_ids?.includes(row.evidence_id))
          .flatMap((row: any) => citationLinks(row, { execution: execution.execution_id }, optionalProductOrigin(webOrigin)))
      ).slice(0, 81) : undefined;return {ok:response.ok,http_status:response.status,data,request_key:key,...(citations ? {citations} : {})}}
      catch{return {ok:false,error:name==='search_securities'||name==='resolve_research_scope'?'backend_unavailable':body?'submission_unknown':'backend_unavailable',request_key:key,guidance:'先查询核对，不要自动创建另一项委托。'}}
    }
  }))
  return tools.map(tool=>tool.name!=='manage_mandate'?tool:{...tool,async execute(input,exec){
    validate(tool.parameters,input)
    const id=JSON.stringify([exec.agent?.session.id,exec.callId,tool.name])
    if(!exec.agent?.session.id||!exec.callId)throw new Error('缺少可信会话')
    const fingerprint=JSON.stringify(input)
    const prior=calls.get(id)
    if(prior){
      if(prior.fingerprint!==fingerprint)throw new Error('同一调用身份不能改写委托定义，请核对原回执')
      if(prior.pending)return prior.pending
      return prior.result
    }
    const entry:{fingerprint:string,result?:any,pending?:Promise<any>}={fingerprint}
    calls.set(id,entry)
    entry.pending=Promise.resolve().then(()=>tool.execute(input,exec)).then(result=>{
      entry.result=result;entry.pending=undefined
      // Only a confirmed durable result or an uncertain submission blocks replay.
      if(!(result as any)?.ok && (result as any)?.error!=='submission_unknown')calls.delete(id)
      else if((result as any)?.saved===false)calls.delete(id)
      if(calls.size>200)calls.delete(calls.keys().next().value!)
      return result
    }).catch(error=>{calls.delete(id);throw error})
    return entry.pending
  }})
}
