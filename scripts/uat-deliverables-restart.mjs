// 由同一任务保存 baseline 后，停止/重启同一受控实例，再执行本脚本。
import assert from 'node:assert/strict'
import {readFile,writeFile,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {controlBrowser} from './uat-dsh-browser.mjs'
const out=resolve(process.env.HUOHUO_SMOKE_OUT??'artifacts/deliverables-uat')
const runtime=JSON.parse(await readFile(join(out,'runtime.json'),'utf8'))
const baseline=JSON.parse(await readFile(join(out,'restart-baseline.json'),'utf8'))
assert.equal(runtime.instance,baseline.instance,'必须验证原受控实例，不得改为新数据')
// 前一轮成功下载记录也可作字节基线，但必须确实早于本次服务启动。
const previous=JSON.parse(await readFile(join(out,'uat-report.json'),'utf8'))
assert.equal(previous.status,'passed')
assert.ok((await stat(join(out,'uat-report.json'))).mtimeMs < (await stat(join(out,'runtime.json'))).mtimeMs,'下载记录必须早于本次重启')
const {browser,page,enter}=await controlBrowser(out,{width:1440,height:1000})
const context=page.context(),report={status:'not-tested',checks:[],model:'controlled',source:'synthetic'}
async function checkDownload(card, filename, hash) {
 const pending=page.waitForEvent('download')
 await card.getByRole('button',{name:'下载',exact:true}).click()
 const download=await pending
 assert.equal(download.suggestedFilename(), filename)
 const stream=await download.createReadStream()
 const digest=createHash('sha256')
 for await(const block of stream)digest.update(block)
 assert.equal(digest.digest('hex'),hash)
}
try{
 await enter()
 for(const file of baseline.files){
  const response=await context.request.get(`http://127.0.0.1:${runtime.web}/api/huohuo/deliverables/download?id=${file.id}&part=file`)
  assert.equal(response.status(),200)
  assert.equal(createHash('sha256').update(await response.body()).digest('hex'),file.sha256)
 }
 report.checks.push({name:`重启后 ${baseline.files.length} 份既有文件通过认证下载，SHA256 均不变`,status:'passed'})
 await page.getByRole('list', { name: '最近对话' }).locator('li button').filter({hasText:'成果受控验收'}).first().click()
 const htmlFiles=baseline.files.filter(f=>f.filename.endsWith('.html'))
 assert.equal(htmlFiles.length,3)
 const vectorFiles=baseline.files.filter(f=>f.filename.endsWith('.svg'))
 assert.equal(vectorFiles.length,1)
 for(const file of [...htmlFiles,...vectorFiles,...baseline.files.filter(f=>f.filename.endsWith('.xlsx'))]){
  const card=page.locator('[data-presented-file]').filter({hasText:file.filename})
  await card.waitFor({timeout:15000})
  await checkDownload(card,file.filename,file.sha256)
  const detail=card.locator('xpath=following::*[@data-presented-file][1]')
  await checkDownload(detail,'交付说明.json',file.notes)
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
 await page.screenshot({path:join(out,'uat-after-restart.png'),fullPage:true});report.status='passed'
}catch(error){report.status='failed';report.error=String(error);throw error}
finally{await browser.close();await writeFile(join(out,'restart-report.json'),JSON.stringify(report,null,2))}
