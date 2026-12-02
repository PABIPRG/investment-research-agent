import test from 'node:test'
import assert from 'node:assert/strict'
import { createNotificationBridge } from '../product/ui/notification-bridge.js'
test('通知桥限制本机地址和请求范围', async () => {
  assert.throws(()=>createNotificationBridge('https://example.com','token'))
  assert.throws(()=>createNotificationBridge('http://user@127.0.0.1:18610','token'))
  const bridge=createNotificationBridge('http://127.0.0.1:18610','test')
  assert.equal((await bridge(new Request('http://localhost/api/huohuo/notifications',{method:'POST'}))).status,405)
  assert.equal((await bridge(new Request('http://localhost/api/huohuo/notification-config?principal=other'))).status,405)
  assert.equal((await bridge(new Request('http://localhost/api/huohuo/notification-config',{method:'POST',body:'{}'}))).status,400)
})
test('应用内策略信号回执使用同一固定命令入口',async()=>{
  const previous=globalThis.fetch;let target=''
  globalThis.fetch=async(url:any)=>{target=String(url);return Response.json({ok:true})}
  try{
    const bridge=createNotificationBridge('http://127.0.0.1:18610','test')
    const id='signal:SIG_'+'a'.repeat(32)
    const response=await bridge(new Request('http://localhost/api/huohuo/app-notification-command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})}))
    assert.equal(response.status,200)
    assert.ok(target.endsWith('/notifications/in-app/respond'))
    target=''
    const evolution='evolution:'+'b'.repeat(32)
    const evolutionResponse=await bridge(new Request('http://localhost/api/huohuo/app-notification-command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:evolution})}))
    assert.equal(evolutionResponse.status,200)
    assert.ok(target.endsWith('/notifications/in-app/respond'))
  }finally{globalThis.fetch=previous}
})
