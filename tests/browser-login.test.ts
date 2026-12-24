import assert from 'node:assert/strict'
import test from 'node:test'
import { createBrowserLoginBridge, browserLoginPath } from '../product/ui/notification-entry/login-host.js'
import { reminderCopyUrl, browserLoginUrl } from '../product/ui/notification-entry/target.js'
import { webEntryUrl } from '../product/ui/dsh/web-host.js'
const token='synthetic-current-process-credential'
test('只使用宿主提供的唯一 Web 认证入口，其他来源和含糊结果都不返回', async () => {
  const base = 'http://127.0.0.1/'
  const web = { label: 'dsh web', open: true, url: base + '?token=' + token }
  assert.equal(webEntryUrl({ connection: { authenticatedUrl: () => web.url } } as any, base), web.url)
  const server = {}
  for (const entries of [[web], [], [web, web], [{ ...web, open: false }],
    [{ ...web, label: 'other' }], [{ ...web, url: 'https://invalid.example/?token=' + token }]]) {
    const host = {
      connection: {}, webServer: server,
      emit(target: unknown, event: string, origin: string, output: unknown[]) {
        assert.equal(target, server)
        assert.equal(event, 'webserver/entry-url')
        assert.equal(origin, base)
        output.push(...entries)
      },
    }
    const bridge = createBrowserLoginBridge(origin => webEntryUrl(host as any, origin))
    const response = await bridge(new Request('https://example.invalid' + browserLoginPath, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }))
    const expected = entries.length === 1 && entries[0] === web
    assert.equal(response.status, expected ? 200 : 503)
    assert.equal((await response.text()).includes(token), expected)
  }
})
test('提醒复制只保留合法定位，不携带认证凭据或任意跳转',()=>{
  const hash='#huohuo-view=chat'
  assert.equal(reminderCopyUrl('https://huohuo.example',hash),'https://huohuo.example/huohuo/open'+hash)
  for(const value of ['','#next=https://evil.example','#huohuo-view=chat&token=secret'])assert.equal(reminderCopyUrl('https://huohuo.example',value),null)
  assert.equal(reminderCopyUrl('javascript:alert(1)',hash),null)
})
test('设置只接受原DSH同站根路径登录地址',()=>{
  assert.equal(browserLoginUrl('/?token='+token,'https://huohuo.example'),'https://huohuo.example/?token='+token)
  for(const value of ['https://evil.example/?token='+token,'/?token='+token+'#next','/?token='+token+'&next=/','/huohuo/open?token='+token])assert.equal(browserLoginUrl(value,'https://huohuo.example'),null)
})
test('登录地址按需来自DSH，拒绝GET、查询参数与任意请求体，不缓存',async()=>{
  let calls=0
  const bridge=createBrowserLoginBridge(base=>{calls++;return base+'?token='+token})
  const request=(path=browserLoginPath,method='POST',body='{}')=>new Request('http://127.0.0.1:19153'+path,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body}:{})})
  for(const req of [request(browserLoginPath,'GET'),request(browserLoginPath+'?next=https://evil.example'),request(browserLoginPath,'POST','{"origin":"https://evil.example"}')])assert.ok((await bridge(req)).status>=400)
  assert.equal(calls,0)
  const response=await bridge(request())
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store')
  assert.deepEqual(await response.json(),{path:'/?token='+token});assert.equal(calls,1)
})
