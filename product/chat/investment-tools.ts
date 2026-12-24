import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import {isIndexScope} from '../index-alert.js'
import {positionRiskQuestion} from '../position-risk-summary.js'
import {beijingTradeTime, securityMarketLabel} from '../entities/presentation.js'
import {businessApi,businessTool,confirmBusiness,cancelled,requestKey,textField,versionField,type Ask} from './business-tools.js'
export const investmentToolNames = ['read_investment_facts','preview_investment_change','commit_investment_change','read_investment_collection','bind_mandate_investment_collection']
const number={type:'number',minimum:0,maximum:1e12}
const payload={type:'object',additionalProperties:false,properties:{security:{type:'object',additionalProperties:false,required:['entity_id','instrument_key','identity_version'],properties:{entity_id:textField,instrument_key:textField,identity_version:textField}},ticker:{type:'string',pattern:'^(?:[0-9]{6}|[08][0-9]{4})$'},name:textField,quantity:number,cost_price:{anyOf:[number,{type:'null'}]},effective_at:textField,reason:{type:'string',maxLength:500},remove:{type:'boolean'},side:{type:'string',enum:['buy','sell']},price:{...number,exclusiveMinimum:0},fees:number,traded_at:textField,affects_holdings:{type:'boolean'},trade_request_id:textField,operation:{type:'string',enum:['amend','void']}}}
const labels:Record<string,string>={holding:'持仓录入/校正',watchlist:'自选变更',trade:'实际成交记录',revision:'成交更正/撤销'}
export function investmentQuestion(p:any):string{
  if(p.command==='position_risk')return positionRiskQuestion(p)
  if(p.command==='risk_adjust'){
    const r=p.after.risk_profile, policy=p.after.risk_policy
    return `确认调整风险偏好？${p.before.risk_profile.label} → ${r.label}。\n承受度 ${r.manual_adjust.risk_tolerance}，期限 ${r.manual_adjust.horizon_years} 年。原问卷答案与 ${r.score}/${r.max_score} 分保留。\n生效预算：单股权重上限 ${policy.risk_budget.single_stock_weight_max*100}%，集中度 HHI ${policy.risk_budget.hhi_max}。\n用于研究约束，不改持仓、已有委托、通知或交易。`
  }
  if(p.command==='risk_profile'){
    const r=p.after.risk_profile
    return `确认保存风险偏好？${r.label}，${r.score}/${r.max_score} 分。\n${r.answers.map((x:any)=>x.label).join('\n')}\n仅供研究背景，不改变持仓、委托、通知或交易。`
  }
  const a=p.payload, code=p.impact?.entry?.ticker||a.ticker
  const before=p.before.holdings.find((x:any)=>x.ticker===code), after=p.after.holdings.find((x:any)=>x.ticker===code)
  const recorded=p.after.trades?.find((t:any)=>t.request_id===p.impact?.entry?.request_id)
  const unit=after?.quantity_unit||before?.quantity_unit||recorded?.quantity_unit||'股/份'
  const number=(v:any)=>v==null?'未知':Number(v).toLocaleString('zh-CN',{maximumFractionDigits:6})
  const values:Record<string,string>={buy:'买入',sell:'卖出',amend:'更正',void:'撤销'}
  const identity=after||p.after.watchlist.find((x:any)=>x.ticker===code)||p.before.watchlist?.find((x:any)=>x.ticker===code)||before||recorded
  const beijing=identity?.exchange==='BSE' && identity.identity_status==='verified'
  const when=(v:string)=>v?(beijing?beijingTradeTime(v):new Date(v).toLocaleString('zh-CN')):'未提供'
  const name=a.name||after?.name||after?.display_name||p.impact?.entry?.name||before?.name||recorded?.display_name||recorded?.name
  if(p.command==='holding' && p.impact?.local_clear_notice){
    const label=name && name!==code ? name+'（'+code+'）' : code
    return [
      '确认清零这笔持仓？',
      label+' · 北交所 · 人民币',
      '持仓数量：'+number(before.quantity)+' → 0 '+unit,
      p.impact.local_clear_notice,
      '原单位成本：'+(before.cost_price==null?'未知':number(before.cost_price)+' 元/'+unit),
      '持仓确认时间：'+when(a.effective_at),
      '原因：'+a.reason,
    ].join('\n')
  }
  const lines=[`确认${labels[p.command]||'投资记录'}？`, `证券：${name||code||'原成交证券'}${name&&code?'（'+code+'）':''}`]
  if(beijing)lines[1]+=' · 北交所 · 人民币'
  else if(identity?.exchange==='HKEX' && identity.identity_status==='verified')
    lines.push(securityMarketLabel('HKEX',identity.currency)+'柜台，仅变更自选')
  else lines.push(identity?.identity_status==='verified'?`类型/市场：${identity.asset_type==='fund'?'基金':'股票'} · ${identity.exchange} · ${identity.instrument_key}`:'证券身份待核实；手工记录不授予策略资格')
  if(p.impact?.entry?.trade_ticker && p.impact.entry.trade_ticker!==code)
    lines.push('成交当时代码 '+p.impact.entry.trade_ticker+'，持仓按现代码 '+code+' 汇总。')
  if(beijing && a.traded_at && p.command==='trade')lines.push('成交时间：'+when(a.traded_at))
  if(beijing && p.impact?.position_risk_impact?.length)lines.push(...p.impact.position_risk_impact)
  if(p.command==='watchlist')lines.push(`自选：${a.remove?'移除':'添加或更新'}；数量 ${p.before.watchlist.length} → ${p.after.watchlist.length}`)
  else {
    lines.push(`持仓数量：${before?number(before.quantity):p.before.holdings_status==='not_recorded'?'尚未录入':'0'} → ${after?number(after.quantity):'0'} ${unit}`,
      `单位成本：${number(before?.cost_price)} → ${number(after?.cost_price)} 元/${unit}`)
    if(a.side)lines.push(`已发生成交：${values[a.side]} ${number(a.quantity)} ${unit}，成交价格 ${number(a.price)} 元，费用 ${number(a.fees)} 元`)
    if(a.operation){
      lines.push(`修订方式：${values[a.operation]}`)
      const original=p.before.trades?.find((t:any)=>t.request_id===a.trade_request_id)
      const revised=p.after.trades?.find((t:any)=>t.request_id===a.trade_request_id)
      if(original&&revised){
        if(a.operation==='void')lines.push(`撤销原成交：${values[original.side]} ${number(original.quantity)} ${unit}，价格 ${number(original.price)} 元，费用 ${number(original.fees)} 元，${when(original.traded_at)}`)
        else{
          for(const [key,label,suffix] of [['quantity','成交数量',unit],['price','成交价格','元'],['fees','成交费用','元']]){
            if(original[key]!==revised[key])lines.push(`${label}：${number(original[key])} → ${number(revised[key])} ${suffix}`)
          }
          if(original.side!==revised.side)lines.push(`成交方向：${values[original.side]} → ${values[revised.side]}`)
          if(original.traded_at!==revised.traded_at)lines.push(`成交时间：${when(original.traded_at)} → ${when(revised.traded_at)}`)
        }
      }
    }
    if(typeof a.affects_holdings==='boolean')lines.push(`持仓处理：${a.affects_holdings?'同步更新持仓':'只补成交记录，不调整持仓'}`)
    if((a.traded_at||a.effective_at) && !(beijing && p.command==='trade'))lines.push(`发生/确认时间：${when(a.traded_at||a.effective_at)}`)
  }
  if(a.reason)lines.push(`原因：${a.reason}`)
  if(p.impact?.gaps?.length)lines.push(...p.impact.gaps.map((g:any)=>`历史缺口：${g.detail}`))
  if(p.impact?.position_risk_impact?.length) {
    if(!beijing)lines.push(...p.impact.position_risk_impact)
    if(identity?.exchange!=='BSE' && p.impact.price_alert_status!=='unsupported')
      lines.push('会按已确认的持仓风险约定更新对应委托；不向券商下单。')
  }
  else lines.push('保存不会向券商下单，不创建或结束委托；未知成本保留未知。')
  return lines.join('\n')
}
export function createInvestmentTools(address:string,token:string,ask?:Ask):ToolDefinition[]{
 const api=businessApi(address,token)
 return [
  businessTool('read_investment_facts','读取本用户持仓、自选、成交、修订、版本及程序计算的 cost_analysis 成本集中度（非实时市值权重，缺成本时完整权重未知）。未录入不等于空仓。include_account=true 时查询同一本地账户的市值、日盈亏、数量、行情时间与缺口，成功空记录为0不代表券商空仓；读取失败不当0。新增/更正使用预览与确认工具。',{include_account:{type:'boolean'}},[],async(a,e)=>{
    try{return {ok:true,observed_at:new Date().toISOString(),data:a.include_account?{account:await api('/investment/account/chat',e,{session_id:e.agent!.session.id})}:await api('/investment',e)}}catch{return {ok:false,error:'investment_read_failed'}}
  }),
  businessTool('preview_investment_change','预览持仓校正、自选、实际成交或修订。不会保存投资事实；确认具体代码、数量、已知成本及发生时间后使用。沪深股票和场内基金可记录，北交所股票可人民币记账、加入自选，港股五位柜台仅限自选。仅将已有北交所持仓校正为零时，先用 read_investment_facts 读取本账户原持仓，沿用其现代码、记录名称（没有记录名称用现代码）和完整 security，quantity 填 0、cost_price 填 null，注明时间和原因。无需重查名录，不新增卖出或收益。京港新增、非零校正和新成交必须核实有效名录。从证券搜索或实体确认取得完整身份时，把 entity_id/instrument_key/identity_version 放在 security，程序复核后在投资预览确认时保存绑定；不要自行生成。旧记录无绑定显示待核实，不是策略资格；成本未知填 null。买卖须明确是否更新持仓，不能将计划当成交。',
   {command:{type:'string',enum:['holding','watchlist','trade','revision']},payload},['command','payload'],async(a,e)=>{
    const p={...a.payload}
    if(['trade','revision'].includes(a.command)){
      if(typeof p.affects_holdings!=='boolean')throw new Error('请确认只补记录还是同时更新持仓')
      p[a.command==='trade'?'request_id':'revision_id']=requestKey(e,a.command)
    }
    return {ok:true,data:await api('/investment/preview',e,{command:a.command,payload:p})}
   }),
  businessTool('commit_investment_change','读取已生成预览，程序展示真实影响并等待用户原生确认后保存。不能由模型填写确认结果。重复调用先核对已有回执；版本冲突重新预览。',{preview_id:{type:'string',pattern:'^[0-9a-f-]{36}$'}},['preview_id'],async(a,e)=>{
    const p=await api('/investment/previews/'+a.preview_id,e)
    if(p.receipt)return {ok:true,data:p.receipt,reconciled:true}
    if(!await confirmBusiness(ask,e,investmentQuestion(p)))return cancelled
    return {ok:true,data:await api('/investment/commit',e,{preview_id:p.preview_id,request_key:p.preview_id})}
   },true),
  businessTool('read_investment_collection','读取持仓或自选的当前/历史集合快照，用于预览委托上下文；不创建或修改委托。',{collection:{type:'string',enum:['holdings','watchlist']},version:{anyOf:[versionField,{type:'null'}]}},['collection'],async(a,e)=>({ok:true,data:await api('/investment/collection',e,{collection:a.collection,version:a.version??null})})),
  businessTool('bind_mandate_investment_collection','为已有委托关联固定/动态持仓或自选上下文。读取真实范围并由原生问答确认；产生新版本，不恢复暂停委托，不自动变为多证券研究。',{
   mandate_id:{type:'string',pattern:'^MND_[a-f0-9]{32}$'},collection:{type:'string',enum:['holdings','watchlist']},mode:{type:'string',enum:['fixed','dynamic']},expected_revision:{...versionField,minimum:1},expected_generation:versionField,expected_fact_version:versionField
  },['mandate_id','collection','mode','expected_revision','expected_generation','expected_fact_version'],async(a,e)=>{
    const current=await api('/mandates/'+a.mandate_id,e)
    if(isIndexScope(current.revision.scope))throw new Error('指数点位提醒仅核对该指数，不能关联持仓或自选。')
    const snapshot=await api('/investment/collection',e,{collection:a.collection,version:null})
    if(current.mandate.current_revision!==a.expected_revision||current.generation!==a.expected_generation||snapshot.fact_version!==a.expected_fact_version)throw new Error('委托或事实版本已变化，请重新读取')
    if(snapshot.status==='not_recorded'||current.mandate.status==='ended')throw new Error('尚未录入事实或委托已结束，不能关联')
    if(!await confirmBusiness(ask,e,`为“${current.revision.goal}”关联${a.collection==='holdings'?'持仓':'自选'}？${a.mode==='fixed'?'固定使用当前记录':'每次使用最新记录'}。对象：${snapshot.members.map((x:any)=>`${x.name}（${x.entity_id.split(':').at(-1)}）`).join('、')||'已确认空集合'}。保存后按新约定跟进，旧约定下尚未开始的执行不再进行；不恢复暂停委托，不自动扩大研究对象。`))return cancelled
    return {ok:true,data:await api('/investment/bind-collection',e,{...a,request_key:requestKey(e,'bind-collection')})}
   },true)
 ]
}
