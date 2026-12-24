// 由同一任务保存 baseline 后，停止/重启同一受控实例，再执行本脚本。
import assert from 'node:assert/strict'
import {readFile,writeFile,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import { connectionRow, switchSource } from './uat-source-controls.mjs'
import {controlBrowser} from './uat-dsh-browser.mjs'
const out=resolve(process.env.HUOHUO_SMOKE_OUT??'artifacts/deliverables-uat')
const runtime=JSON.parse(await readFile(join(out,'runtime.json'),'utf8'))
const baseline=JSON.parse(await readFile(join(out,'restart-baseline.json'),'utf8'))
assert.equal(runtime.instance,baseline.instance,'必须验证原受控实例，不得改为新数据')
// 前一轮成功下载记录也可作字节基线，但必须确实早于本次服务启动。
const previous=JSON.parse(await readFile(join(out,'uat-report.json'),'utf8'))
assert.equal(previous.status,'passed')
assert.ok((await stat(join(out,'uat-report.json'))).mtimeMs < (await stat(join(out,'runtime.json'))).mtimeMs,'下载记录必须早于本次重启')
assert.equal(baseline.files.length,8)
const {browser,page,enter,errors,button,origin}=await controlBrowser(out,{width:1440,height:1000})
const report={status:'not-tested',checks:[],model:'controlled',source:'synthetic'}
const downloadPart=(id,part)=>page.context().request.get(origin+'/api/huohuo/deliverables/download?id='+id+'&part='+part)
async function checkDownload(card, filename, hash) {
 const button=card.getByRole('button',{name:'下载',exact:true})
 await button.scrollIntoViewIfNeeded()
 const [download]=await Promise.all([
  page.waitForEvent('download',{timeout:15000}),
  button.click({timeout:12000})
 ])
 assert.equal(download.suggestedFilename(), filename)
 const stream=await download.createReadStream()
 const digest=createHash('sha256')
 for await(const block of stream)digest.update(block)
 assert.equal(digest.digest('hex'),hash)
}
try{
 await enter()
 for(const file of baseline.files){
  for(const [part,expected] of [['file',file.sha256],['metadata',file.metadataSha256]]){
   const response=await downloadPart(file.id,part)
   assert.equal(response.status(),200)
   assert.equal(createHash('sha256').update(await response.body()).digest('hex'),expected)
  }
 }
 report.checks.push({name:'重启后八份主文件和交付说明通过认证下载，SHA256 均不变',status:'passed'})
 await page.getByRole('list', { name: '最近对话' }).locator('li button').filter({hasText:'成果受控验收'}).first().click()
 const htmlFiles=baseline.files.filter(f=>f.filename.endsWith('.html'))
 assert.equal(htmlFiles.length,3)
 const vectorFiles=baseline.files.filter(f=>f.filename.endsWith('.svg'))
 assert.equal(vectorFiles.length,1)
 for(const file of [...htmlFiles,...vectorFiles,...baseline.files.filter(f=>f.filename.endsWith('.xlsx'))]){
  // Space the twelve actual downloads across browser download windows.
  if(file.filename.endsWith('.xlsx'))await page.waitForTimeout(1100)
  const card=page.locator('[data-presented-file]').filter({hasText:file.filename})
  await card.waitFor({timeout:15000})
  await checkDownload(card,file.filename,file.sha256)
  const detail=card.locator('xpath=following::*[@data-presented-file][1]')
  await checkDownload(detail,'交付说明.json',file.metadataSha256)
  if(file.filename.endsWith('.svg')){
   await card.getByRole('button',{name:'预览',exact:true}).click()
   const img=page.getByRole('img',{name:file.filename,exact:true})
   await img.evaluate(el=>el.decode())
   assert.ok(await img.evaluate(el=>el.naturalWidth>0))
   await page.getByRole('button',{name:'关闭预览',exact:true}).click()
   report.checks.push({name:'重启后从原会话预览同一张 SVG',status:'passed'})
  }
  report.checks.push({name:'重启后从历史卡片取回 '+file.filename+' 及对应说明，内容不变',status:'passed'})
 }
 await page.waitForFunction(()=>!document.querySelector('[data-huohuo-conversation]')?.hasAttribute('data-history-transition'))
 await page.screenshot({path:join(out,'uat-after-restart.png'),fullPage:true})
 await button('设置').first().click()
 await button('资料源').first().click()
 const source=page.getByRole('region',{name:'行情与基础数据源'})
 await switchSource(connectionRow(source,'AKShare 聚合公开接口'),false)
 for(const file of baseline.files)for(const part of ['file','metadata']){
  const response=await downloadPart(file.id,part)
  assert.ok([400,403,404].includes(response.status()),'停用后应拒绝旧下载链接，实际状态 '+response.status())
 }
 report.checks.push({name:'停用后十六个旧下载地址均不可用',status:'passed'})
 assert.deepEqual(errors,[])
 report.status='passed'
}catch(error){
 report.status='failed';report.error=String(error)
 await page.screenshot({path:join(out,'restart-failure.png'),fullPage:true}).catch(()=>{})
 throw error
}
finally{await browser.close();await writeFile(join(out,'restart-report.json'),JSON.stringify(report,null,2))}
