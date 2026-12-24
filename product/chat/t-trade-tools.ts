import type {ToolDefinition} from '@deepseek-ai/dsh-tools'
import {businessApi,businessTool,confirmBusiness,cancelled,requestKey,type Ask} from './business-tools.js'
export const tTradeToolNames=['create_t_trade_reminder','manage_t_trade_reminder']
export function createTTradeTools(address:string,token:string,ask?:Ask):ToolDefinition[]{
  const api=businessApi(address,token)
  return [
    businessTool('create_t_trade_reminder','用户明确要“低吸提醒，并在低吸后快速拉升时提醒做T”时使用。先用 confirm_research_entities 确认沪深 A 股；低吸价与观察涨幅必须明确，不猜测。先建立低吸委托，低吸到价后产生做T观察。两项需分别确认报价来源才会检查；只提醒，不自动交易、不改持仓。A股 T+1：当日买入的股份当日不能卖出，只有此前已有底仓才支持同日做T；工具会在确认和回执中说明。观察窗口到下一交易日收盘，遇休市顺延；交易日历不可用时按工作日估算并标注。',{
      confirmation_id:{type:'string',minLength:1,maxLength:200,description:'confirm_research_entities 保存并返回的有效确认编号，不得编造'},
      ticker:{type:'string',pattern:'^[0-9]{6}$',description:'六位沪深 A 股代码'},
      buy_below:{type:'number',exclusiveMinimum:0,maximum:1000000,description:'低吸提醒价：价格不高于该值时提醒，单位元/股'},
      surge_percent:{type:'number',minimum:0.5,maximum:20,description:'低吸提醒后较当时价格再上涨多少百分比时提醒做T；未填写按3%处理'},
      quantity:{type:'integer',minimum:100,maximum:10000000,description:'可选的参考数量（股），须为100股的整数倍；不是下单数量'},
      goal:{type:'string',minLength:1,maxLength:4000,description:'可选；用户对这只股票低吸/做T的自然语言目标，不参与程序执行'},
      contact_note:{type:'string',minLength:1,maxLength:1000,description:'可选；提醒备注，不编译为任意条件'}
    },['confirmation_id','ticker','buy_below'],async(a,e)=>{
      const surge=a.surge_percent??3
      const quantity=a.quantity?`参考数量：${a.quantity} 股。`:'未设置参考数量。'
      if(!await confirmBusiness(ask,e,`建立低吸与做T提醒？\n股票：${a.ticker}\n低吸提醒：价格不高于 ${a.buy_below.toFixed(2)} 元时，在应用内提醒一次。\n低吸委托和后续做T观察需要分别确认资料源。未确认前不会检查价格。\n做T观察确认后，价格较低吸提醒时再上涨 ${surge}% 时，在应用内提醒一次。\n${quantity}\n观察窗口到下一交易日收盘（遇休市顺延；交易日历不可用时按工作日估算并标注）。\n只提醒，不会自动下单或修改持仓。A股 T+1：当日买入的股份当日不能卖出，只有此前已有底仓才支持同日做T。\n低吸到价后，在委托详情中为本次观察选择资料源。`))return cancelled
      return {ok:true,data:await api('/t-trade/create',e,{...a,surge_percent:surge,request_key:requestKey(e,'t-trade-create'),session_id:e.agent!.session.id})}
    },true),
    businessTool('manage_t_trade_reminder','用户明确要求取消做T观察或停止整项低吸提醒时使用。先读取 get_mandate 的 t_trade 状态并原样使用 watch_id；不把取消做T等同于结束低吸，也不删除历史提醒。cancel 只结束本次做T观察，低吸提醒保留；disable 结束低吸来源委托并立即结束其做T观察。最终变更由原生确认。',{
      action:{type:'string',enum:['cancel','disable']},
      mandate_id:{type:'string',pattern:'^MND_[a-f0-9]{32}$',description:'低吸提醒的来源委托 ID'},
      watch_id:{type:'string',pattern:'^TTW_[a-f0-9]{32}$',description:'cancel 时必填，来自 get_mandate 的 t_trade.watches'}
    },['action','mandate_id'],async(a,e)=>{
      const current=await api('/mandates/'+a.mandate_id,e)
      const info=current?.t_trade
      if(!info||info.kind!=='low_buy')throw Error('该委托不是低吸做T提醒，请刷新查询')
      const name=current.display_name||info.ticker||a.mandate_id
      if(a.action==='cancel'){
        if(!a.watch_id)throw Error('取消做T观察需要有效的 watch_id，请先读取委托详情')
        const watch=(info.watches||[]).find((x:any)=>x.watch_id===a.watch_id)
        if(!watch)throw Error('做T观察不存在或已结束，请刷新委托详情')
        if(!await confirmBusiness(ask,e,`取消 ${name} 的这次做T观察？\n低吸提醒会继续保留；只取消当前做T观察，已发出的提醒不会撤回，历史联系记录保留。\n当前观察状态：${watch.detail||({armed:'正在观察',triggered:'已达到观察线'} as Record<string,string>)[watch.status]||'请先核对观察状态'}；观察至 ${watch.window_end}。`))return cancelled
        return {ok:true,data:await api('/t-trade/cancel',e,{watch_id:a.watch_id,request_key:requestKey(e,'t-trade-cancel')})}
      }
      if(!await confirmBusiness(ask,e,`停止 ${name} 的低吸与做T提醒？\n将结束低吸来源委托，并立即结束其尚未结束的做T观察；已发出的提醒不会撤回，历史提醒和联系记录保留。\n后续不再检查该股票的价格条件；需要时可重新建立。`))return cancelled
      return {ok:true,data:await api('/t-trade/disable',e,{mandate_id:a.mandate_id,request_key:requestKey(e,'t-trade-disable')})}
    },true)
  ]
}
