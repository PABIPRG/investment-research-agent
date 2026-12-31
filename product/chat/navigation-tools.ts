import {businessApi,businessTool,textField} from './business-tools.js'
import {productOrigin} from './public-url.js'
export const navigationToolNames=['open_product_view']
export function createNavigationTools(address:string,token:string,webOrigin:string|(()=>string|undefined)|undefined=process.env.HUOHUO_CHAT_WEB_ORIGIN){
 const api=businessApi(address,token)
 return [businessTool('open_product_view','生成本产品页面入口，用户点击链接进入；可定位属于当前用户的委托。打开具体策略必须用 evolution 和回执的 strategy_id，定位本次回测另传 run_id。仅导航，不修改业务；模型或渠道凭据在安全表单填写。',{
  view:{type:'string',enum:['chat','mandates','investment','notifications','activity','evolution','settings']},run_id:{...textField,pattern:"^SRN_[a-f0-9]{32}$"},strategy_id:{...textField,pattern:"^STR_[a-f0-9]{24}$"},mandate_id:{...textField,pattern:'^MND_[a-f0-9]{32}$'},decision_id:{...textField,pattern:'^DEC_[a-f0-9]{32}$'},execution_id:{...textField,pattern:'^[a-f0-9-]{36}$'},attention_id:{...textField,pattern:'^ATN_[a-f0-9]{32}$'}
 },['view'],async(a,e)=>{
  if(a.decision_id&&a.execution_id)throw Error('一次请选择一条提醒或执行记录')
  if(a.strategy_id && (a.view!=='evolution'||!/^STR_[a-f0-9]{24}$/.test(a.strategy_id)))throw Error('策略定位需要有效的策略编号和验证与演进页面')
  if(a.run_id && (!a.strategy_id||!/^SRN_[a-f0-9]{32}$/.test(a.run_id)))throw Error('回测定位需要策略编号和回测编号')
  let mandate:any
  if(a.mandate_id){if(a.view!=='mandates')throw new Error('只有委托页支持委托定位');mandate=await api('/mandates/'+a.mandate_id,e)}
  if(a.decision_id&&!mandate?.decisions?.some((d:any)=>d.decision_id===a.decision_id))throw Error('提醒不属于这项委托')
  if(a.execution_id&&!mandate?.executions?.some((r:any)=>r.execution_id===a.execution_id))throw Error('研究记录不属于这项委托')
  let attention:any
  if(a.attention_id){attention=(await api('/notifications/attention',e)).items.find((r:any)=>r.id===a.attention_id);if(!attention)throw Error('待处理事项已结束或不可访问');if(attention.mandate_id!==a.mandate_id && attention.mandate_id)throw Error('待处理事项不属于这项委托');if(attention.session_id&&a.view!=='chat')throw Error('请打开原对话处理')}
  if(a.view==='settings')return {ok:true,view:'settings',navigation_required:true,guidance:'请点击顶部账号菜单中的「设置」→「模型」进入原生 API Key 表单；当前 DSH 未公开设置打开 API。不要在聊天中填写模型密钥。'}
  const origin=productOrigin(typeof webOrigin==='function'?webOrigin():webOrigin)
  const labels:Record<string,string>={chat:'对话',mandates:'我的委托',investment:'持仓与自选',notifications:'提醒方式',settings:'设置',activity:'动态',evolution:'验证与演进'}
  const params=new URLSearchParams({'huohuo-view':a.view})
  for(const [k,v] of Object.entries({strategy:a.strategy_id,run:a.run_id,mandate:a.mandate_id,decision:a.decision_id,execution:a.execution_id||attention?.execution_id,attention:a.attention_id,session:attention?.session_id}))if(v)params.set(k,String(v))
  return {ok:true,view:a.view,url:origin+'/#'+params,label:a.attention_id?'查看待处理事项':a.decision_id?'查看这次提醒':'打开'+labels[a.view],guidance:'将此入口原样作为可点击链接提供给用户；入口来自DSH可信公开地址，禁止改写为内部API、模型地址或回环监听地址。用户点击后打开页面。尚未代替用户保存或填写任何内容。'}
 })]
}
