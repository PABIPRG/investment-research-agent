import {setTimeout as delay} from 'node:timers/promises'
import {request,type Instance} from './instance.js'
/** Reminders must keep moving while a research model or source request is slow. */
export async function notificationLoop(config:Instance,signal:AbortSignal){
  while(!signal.aborted){
    try{await request(config,'/worker/notifications/tick',{},'worker',undefined,signal)}
    catch{if(signal.aborted)break /* Same outbox and uncertain receipts; never replay transports here. */}
    await delay(1000,undefined,{signal}).catch(()=>{})
  }
}
