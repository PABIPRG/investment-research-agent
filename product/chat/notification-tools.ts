import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { channelLabels as labels, configurableChannels } from '../notification-channels.js'
import {businessApi,businessTool,confirmBusiness,cancelled,requestKey,versionField,channelsField,type Ask} from './business-tools.js'
export const notificationToolNames=['read_notification_settings','list_notification_deliveries','update_notification_preferences','clear_notification_channel','prepare_notification_test','send_notification_test','read_notification_tests','read_pending_reminders','respond_pending_reminder','list_browser_push_devices','remove_browser_push_device']
const zone=(z:string)=>z==='Asia/Shanghai'?'北京时间':z
// 聊天只读取模式和状态，分组名、地址与凭据始终留在设置表单。
function barkModes({server='official',auth='none',encryption='none',group,return_link_available}:Record<string,unknown>){
 return {
  ...(server==='official'||server==='custom'?{server}:{}),
  ...(auth==='none'||auth==='basic'?{auth}:{}),
  ...(typeof encryption==='string'&&/^(?:none|aes-(?:128|192|256)-(?:gcm|cbc|ecb))$/.test(encryption)?{encryption}:{}),
  group_configured:typeof group==='string'&&group.length>0,
  ...(typeof return_link_available==='boolean'?{return_link_available}:{}),
 }
}
export function publicSettings(config:any){
 const external=Object.fromEntries(Object.entries(config.external||{}).map(([k,v]:[string,any])=>[k,{
  configured:!!v.configured,secret_saved:v.secret_saved,
  ...(k==='bark'&&v.configured?barkModes(v):{}),
 }]))
 return {revision:config.revision,enabled:config.enabled,channels:config.channels,timezone:config.timezone,quiet_hours:config.quiet_hours,external_status:config.external_status,external}
}
export function createNotificationTools(address:string,token:string,ask?:Ask):ToolDefinition[]{
 const api=businessApi(address,token)
 return [
  businessTool('list_browser_push_devices','读取当前用户已登记的浏览器推送设备及版本；不返回订阅地址或密钥。新设备须在浏览器提醒方式页面点击授权。',{},[],async(_a,e)=>{
   const data=await api('/notifications/webpush',e)
   return {ok:true,data:{enabled:data.enabled,devices:data.devices.map(({id,label,origin,status,revision}:any)=>({id,label,origin,status,revision}))}}
  }),
  businessTool('remove_browser_push_device','移除已查询的浏览器设备，停止之后的推送；原生确认后执行，不能撤回已提交的通知。再次启用须在设备浏览器操作。',{
   id:{type:'string',pattern:'^WPS_[a-f0-9]{32}$'},expected_revision:versionField
  },['id','expected_revision'],async(a,e)=>{
   const data=await api('/notifications/webpush',e),device=data.devices.find((d:any)=>d.id===a.id)
   if(!device||device.revision!==a.expected_revision)throw Error('设备订阅已变化，请刷新核对')
   if(!await confirmBusiness(ask,e,`移除浏览器推送设备「${device.label}」？\n入口：${device.origin}\n停止此设备之后的推送，已提交的通知无法撤回。`))return cancelled
   const result=await api('/notifications/webpush/remove',e,a)
   return {ok:true,data:{id:result.id,label:result.label,status:result.status,revision:result.revision}}
  },true),
  businessTool('read_pending_reminders','读取服务端仍需处理的事项，含原委托或原对话引用、已查看和稍后提醒时间；查看不代表解决。',{},[],async(_a,e)=>({ok:true,data:await api('/notifications/attention',e)})),
  businessTool('respond_pending_reminder','对已查询的待处理事项标记查看、延后一小时或明确忽略；查看不解决事项。稍后或忽略由原生确认，不触发研究，不重发 unknown 通知。',{
    id:{type:'string',pattern:'^ATN_[a-f0-9]{32}$'},action:{type:'string',enum:['view','snooze','ignore']}
  },['id','action'],async(a,e)=>{
    const list=await api('/notifications/attention',e),item=list.items.find((r:any)=>r.id===a.id)
    if(!item)throw Error('该事项已结束或不属于当前用户，请刷新查询')
    if(a.action==='ignore'&&item.session_id)throw Error('请回到原对话回答或取消；忽略提醒不能代替原生确认')
    if(a.action!=='view'&&!await confirmBusiness(ask,e,`${a.action==='snooze'?'1 小时后再提醒这件事？到期先检查是否仍需处理。':'忽略这件事？不再提醒此项，原研究与记录会保留。'}\n${item.title}`))return cancelled
    return {ok:true,data:await api('/notifications/attention/respond',e,{...a,request_key:requestKey(e,'attention-response')})}
  },true),
  businessTool('read_notification_settings','读取脱敏通知配置、静默时段与 Bark 服务类型、认证和加密方式、是否分组及能否附回访链接。不返回分组名或密钥，无法确认设备是否收到消息。',{},[],async(_a,e)=>({ok:true,data:publicSettings(await api('/notifications/config',e))})),
  businessTool('list_notification_deliveries','读取当前用户投递状态和回访委托引用。需要研究理由时用 get_mandate。accepted 不等于 delivered，unknown 不能自动重发。',{},[],async(_a,e)=>{
    const {items}=await api('/notifications',e)
    // Delivery status is independent of the right to read the underlying research.
    const fields=['decision_id','research_decision_id','kind','mandate_id','source_id','channel','status','attempts','updated_at','source_status']
    return {ok:true,data:{items:items.map((item:Record<string,unknown>)=>
      Object.fromEntries(fields.filter(k=>Object.hasOwn(item,k)).map(k=>[k,item[k]])))}}
  }),
  businessTool('update_notification_preferences','修改提醒开关、已配置渠道、时区和每日静默；程序读取前值并要求真实用户确认。现有和新委托统一按此配置联系，不发送测试消息，不接受密钥和接收目标。',{
   expected_revision:versionField,enabled:{type:'boolean'},channels:channelsField,timezone:{type:'string',minLength:1,maxLength:100},quiet_hours:{anyOf:[{type:'null'},{type:'object',properties:{start:{type:'string',pattern:'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'},end:{type:'string',pattern:'^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'}},required:['start','end'],additionalProperties:false}]}
  },['expected_revision','enabled','channels','timezone','quiet_hours'],async(a,e)=>{
   const c=await api('/notifications/config',e)
   if(c.revision!==a.expected_revision)throw new Error('配置版本已变化，请刷新核对')
   if(a.enabled&&a.channels.some((ch:string)=>ch!=='app'&&!c.external?.[ch]?.configured))throw new Error('渠道未配置，请先到「提醒方式」的安全表单填写')
   const quiet=(q:any)=>q?`${q.start}–${q.end}${q.start===q.end?'（全天静默）':''}`:'不设置静默'
   if(!await confirmBusiness(ask,e,`保存联系偏好？\n提醒：${c.enabled?'启用':'关闭'} → ${a.enabled?'启用':'关闭'}\n渠道：${c.channels.map((x:string)=>labels[x]).join('、')} → ${a.channels.map((x:string)=>labels[x]).join('、')}${c.timezone===a.timezone?'':`\n时区：${zone(c.timezone)} → ${zone(a.timezone)}`}\n静默：${quiet(c.quiet_hours)} → ${quiet(a.quiet_hours)}\n现有和新委托统一使用这些渠道；仍待处理事项可补投一次，不批量补发历史研究。关闭会阻止尚未开始的发送，在途请求无法撤回。`))return cancelled
   return {ok:true,data:publicSettings(await api('/notifications/config',e,a))}
  },true),
  businessTool('clear_notification_channel','清除指定外部渠道的已保存凭据和目标；原生确认后执行。不可恢复，需在安全表单重新配置；不修改其它渠道。',{
   channel:{type:'string',enum:configurableChannels},expected_revision:versionField
  },['channel','expected_revision'],async(a,e)=>{
   const c=await api('/notifications/config',e)
   if(c.revision!==a.expected_revision)throw new Error('配置版本已变化，请刷新')
   const channels=c.channels.filter((x:string)=>x!==a.channel);if(!channels.length)channels.push('app')
   if(!await confirmBusiness(ask,e,`清除${labels[a.channel]}的凭据和接收目标，并从启用渠道移除？需要重新填写才能恢复。保留渠道：${channels.map((x:string)=>labels[x]).join('、')}。已在途请求无法撤回。`))return cancelled
   return {ok:true,data:publicSettings(await api('/notifications/config',e,{expected_revision:c.revision,enabled:c.enabled,timezone:c.timezone,quiet_hours:c.quiet_hours,channels,external:{[a.channel]:{clear:true}}}))}
  },true),
  businessTool('prepare_notification_test','用户明确要求测试提醒后，核对已配置渠道及接收目标，准备一条测试；准备不会发送。测试忽略静默，仍需总开关、渠道启用和有效配置。不接受凭据或任意目标。',{
   channel:channelsField.items,expected_revision:versionField,subscription_id:{type:'string',pattern:'^WPS_[a-f0-9]{32}$'}
  },['channel','expected_revision'],async(a,e)=>({ok:true,data:await api('/notifications/tests/prepare',e,{...a,session_id:e.agent!.session.id,request_key:requestKey(e,'notification-test')})})),
  businessTool('send_notification_test','发送已准备的一条固定测试提醒；本工具从服务端读取目标并发起原生确认，不要提前重复询问。忽略静默，总开关/渠道/配置仍须有效。已提交或结果未知只返回记录，不重发。',{
   test_id:{type:'string',pattern:'^NTT_[a-f0-9]{32}$'}
  },['test_id'],async(a,e)=>{
   const p=await api('/notifications/tests/inspect',e,{test_id:a.test_id,session_id:e.agent!.session.id})
   if(p.status!=='prepared')return {ok:true,data:p,submitted:false}
   if(!await confirmBusiness(ask,e,`发送一条测试提醒？\n渠道：${labels[p.channel]}\n接收目标：${p.target_summary}\n固定消息：火火 · 测试提醒；不含研究结论，不建立委托。\n本次忽略静默时间；仍需总开关、渠道启用与已保存配置有效。渠道受理不代表送达或已读，未知结果不自动重发。`)){await api('/notifications/tests/cancel',e,{test_id:p.test_id,session_id:e.agent!.session.id});return cancelled}
   return {ok:true,data:await api('/notifications/tests/send',e,{test_id:p.test_id,request_key:p.request_key,session_id:e.agent!.session.id})}
  },true),
  businessTool('read_notification_tests','查询本实例最近20条手动测试提醒记录。与正式委托通知分开；渠道受理不等于送达或已读，未知不得自动重发。',{},[],async(_a,e)=>({ok:true,data:await api('/notifications/tests',e)}))
 ]
}
