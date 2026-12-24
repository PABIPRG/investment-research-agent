// 先以独立端口运行 smoke-skills --serve --deliverables；不使用真实模型或来源。
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { connectionRow, switchSource } from './uat-source-controls.mjs'
const out=resolve(process.env.HUOHUO_SMOKE_OUT??'artifacts/deliverables-uat')
const runtime=JSON.parse(await readFile(join(out,'runtime.json'),'utf8'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'))
import { controlBrowser } from './uat-dsh-browser.mjs'
const {browser,page,enter,errors,button}=await controlBrowser(out,{width:1440,height:1000})
const context=page.context()
const report={status:'not-tested',model:'controlled',source:'synthetic',checks:[],screenshots:[],files:[]}
const pass=name=>report.checks.push({name,status:'passed'})
const downloads=join(out,'downloads');await mkdir(downloads,{recursive:true})
async function save(button, suffix){
 const pending=page.waitForEvent('download',{timeout:15000});await button.click();const download=await pending
 const path=join(downloads,suffix+'-'+download.suggestedFilename());await download.saveAs(path)
 const bytes=await readFile(path);report.files.push({name:download.suggestedFilename(),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});return {path,bytes}
}
async function verifyOfflineReport(file,metadata){
 const offline=await browser.newContext({offline:true,javaScriptEnabled:false})
 try{
  const reportPage=await offline.newPage(), requests=[]
  reportPage.on('request',req=>{if(!req.url().startsWith('file:'))requests.push(req.resourceType())})
  await reportPage.goto(pathToFileURL(file.path).href)
  const source=metadata.sources[metadata.evidence_ids[0]]
  assert.deepEqual(source.content_upstreams,['sina'])
  assert.equal('data' in source,false)
  assert.ok(!file.bytes.includes('PRIVATE-SUPPLIER-RESPONSE'))
  const rows=[]
  for(let i=0;i<92;i++){
    const d=new Date(Date.UTC(2026,6,1+i))
    if(![0,6].includes(d.getUTCDay()))rows.push({date:d.toISOString().slice(0,10),
      close:i===42?null:Number((4000+2*i+58*Math.sin(i/8)+20*Math.sin(i/2)).toFixed(2))})
  }
  assert.equal(rows.length,66)
  const cells=await reportPage.locator('tbody td').allTextContents()
  assert.equal(cells.length,2*rows.length)
  for(const [index,row] of rows.entries()){
   assert.equal(cells[2*index],row.date)
   const value=cells[2*index+1]
   if(row.close===null)assert.equal(value,'缺失')
   else {assert.ok(value.trim());assert.equal(Number(value),row.close)}
  }
  const body=await reportPage.locator('body').innerText()
  for(const text of ['sina','000300',metadata.evidence_ids[0],metadata.limitations])assert.ok(body.includes(text),text)
  assert.equal(await reportPage.locator('script,link,img,iframe,form,object,a,embed').count(),0)
  // 逐点对照留存数据和图中可见坐标轴，避免表格正确、折线却错位或跨过缺值。
  const lines=await reportPage.locator('svg polyline').evaluateAll(items=>
   items.map(line=>Array.from(line.points,p=>[p.x,p.y])))
  const ticks=(await reportPage.locator('.scale span').allTextContents()).map(t=>Number(t.replaceAll(',','')))
  const first=Date.parse(rows[0].date), span=Date.parse(rows.at(-1).date)-first
  const gap=rows.findIndex(item=>item.close===null)
  assert.ok(gap>0&&gap<rows.length-1)
  assert.deepEqual(lines.map(line=>line.length),[gap,rows.length-gap-1])
  for(const [index,[x,y]] of lines.flat().entries()){
   const row=rows[index<gap?index:index+1]
   assert.ok(Math.abs(x-1000*(Date.parse(row.date)-first)/span)<.001,row.date)
   assert.ok(Math.abs(y-300*(ticks[0]-row.close)/(ticks[0]-ticks.at(-1)))<.001,row.date)
  }
  for(const width of [1440,390,320]){
   await reportPage.setViewportSize({width,height:900})
   assert.ok(await reportPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
   assert.ok(await reportPage.locator('svg.plot').evaluate(el=>el.clientHeight>=175))
   assert.ok(await reportPage.locator('figcaption').evaluate(caption=>{
    const visible=[...caption.querySelectorAll('text')].map(label=>label.getBoundingClientRect()).filter(rect=>rect.width)
    return visible.length>=2&&visible.every((rect,i)=>!i||rect.left>visible[i-1].right)
   }))
   await reportPage.screenshot({path:join(out,`offline-${width}.png`),fullPage:true})
   report.screenshots.push(`offline-${width}.png`)
  }
  assert.deepEqual(requests,[])
  pass('HTML：禁用网络和脚本，全部日线与留存证据一致，缺值处断线，320/390/1440px 可读')
 }finally{await offline.close()}
}
async function checkGeneralReport(kind, file, metadata) {
  const offline=await browser.newContext({offline:true,javaScriptEnabled:false})
  try {
    const doc=await offline.newPage(), requests=[]
    doc.on('request',req=>{if(!req.url().startsWith('file:'))requests.push(req.resourceType())})
    await doc.goto(pathToFileURL(file.path).href)
    assert.equal(await doc.title(),metadata.title)
    assert.equal(await doc.locator('script,link,img,iframe,form,object,a,embed,foreignObject').count(),0)
    const body=await doc.locator('body').innerText()
    for(const value of [metadata.limitations,'模型分析','用户提供'])assert.ok(body.includes(value))
    assert.ok(!body.includes('指数走势')&&!body.includes('收盘点位'))
    if(kind==='文字'){
      // This conversation already used market data, even when the model passes no IDs.
      assert.ok(metadata.evidence_ids.length>0)
      assert.ok(Object.values(metadata.sources).every(s=>!('data' in s)))
      assert.ok(body.includes('客户收到货后，通常要等多久才会付款？'))
      assert.equal(await doc.locator('svg,table,dl').count(),0)
    }else{
      const evidence=metadata.sources[metadata.evidence_ids[0]]
      for(const value of [...evidence.content_upstreams,'销售额和回款请分开核对。','原始数据'])assert.ok(body.includes(value))
      assert.deepEqual(await doc.locator('dd').allTextContents(),['82','75','19'])
      assert.equal('data' in evidence,false)
      const ordered=[...metadata.tables[0].rows].reverse()
      assert.deepEqual(ordered.map(row=>[row.amount,row.value]),[[62,52],[65,61],[61,56],[72,null],[74,63],[70,68],[78,66],[82,75]])
      const curves=await doc.locator('svg.plot polyline').evaluateAll(lines=>lines.map(line=>({
        series:line.getAttribute('class'),points:Array.from(line.points,p=>[p.x,p.y])
      })))
      assert.deepEqual(curves.map(c=>c.points.length),[8,3,4])
      const ticks=(await doc.locator('.line .scale span').allTextContents()).map(Number)
      for(const curve of curves)for(const [x,y] of curve.points){
        const i=Math.round(x*7/1000)
        const expected=ordered[i][curve.series==='s0'?'amount':'value']
        assert.ok(expected!==null&&Math.abs(x-i*1000/7)<.001)
        assert.ok(Math.abs(y-300*(ticks[0]-expected)/(ticks[0]-ticks.at(-1)))<.001)
      }
      const bars=await doc.locator('.bar rect').evaluateAll(rects=>rects.map(r=>[r.y.baseVal.value,r.height.baseVal.value]))
      const zero=await doc.locator('.bar line.baseline').evaluate(l=>l.y1.baseVal.value)
      assert.equal(bars.length,3)
      assert.ok(bars[0][0]<zero&&Math.abs(bars[0][0]+bars[0][1]-zero)<.001)
      assert.ok(bars[1][0]===zero&&bars[1][1]>0&&bars[2][1]===0)
      assert.ok(Math.abs(bars[0][1]/bars[1][1]-8/3)<.001)
      const rows=await doc.locator('table').first().locator('tbody tr').allTextContents()
      assert.equal(rows.length,ordered.length)
      assert.deepEqual(await doc.locator('table').last().locator('td').allTextContents(),
        ['华东','8%','华南','-3%','华北','0%','西部','缺失','华中','缺失','北部','缺失','东南','缺失','东北','缺失'])
    }
    for(const width of [1440,390,320]){
      await doc.setViewportSize({width,height:900})
      assert.ok(await doc.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      if(kind==='图文'){
        assert.equal(await doc.locator('svg.plot').count(),2)
        const graph=doc.locator('.diagram-scroll svg')
        assert.equal(await graph.locator('polyline').count(),4)
        assert.ok(await graph.evaluate(svg=>svg.clientWidth>=svg.viewBox.baseVal.width-1),'流程图文字须按原字号显示')
        if(width<=390)assert.ok(await graph.evaluate(svg=>svg.parentElement.scrollWidth>svg.parentElement.clientWidth))
        assert.ok(await doc.locator('svg.plot').evaluateAll(plots=>plots.every(p=>p.clientWidth>100&&p.clientHeight>=175)))
        assert.ok(await doc.locator('.scale span').evaluateAll(labels=>labels.every(label=>{
          const range=document.createRange()
          range.selectNodeContents(label)
          return range.getClientRects().length===1
        })),'纵轴数字和百分号必须在同一行')
        assert.ok(await doc.locator('.chart-scroll').evaluateAll(charts=>charts.every(c=>c.scrollWidth<=c.clientWidth+1||getComputedStyle(c).overflowX==='auto')),
          '窄屏下所有类别均可见或能在图内横向查看')
        assert.ok(await doc.locator('.category figcaption span').evaluateAll(spans=>{
          const rects=spans.map(s=>s.getBoundingClientRect())
          return rects.every((r,i)=>!i||r.left>=rects[i-1].right-.1)
        }))
      }
      const shot='offline-'+kind+'-'+width+'.png'
      await doc.screenshot({path:join(out,shot),fullPage:true}); report.screenshots.push(shot)
    }
    assert.deepEqual(requests,[])
    pass(kind+'报告离线禁脚本验证，内容、来源和窄屏布局正确')
  }finally{await offline.close()}
}

async function checkPreviews() {
  const button=(root,name)=>root.getByRole('button',{name,exact:true})
  const cards=page.locator('[data-presented-file]')
  const html=cards.filter({hasText:'渠道复盘'})
  const pane=page.locator('aside[aria-label="文件预览"],dialog[aria-label="文件预览"]')
  assert.equal(await button(cards.filter({hasText:'交付说明.json'}),'预览').count(),0)
  assert.equal(await button(cards.filter({hasText:/\.xlsx|\.csv/}),'预览').count(),0)
  await button(html,'预览').click({timeout:6000})
  const frame=pane.locator('iframe')
  await frame.waitFor({timeout:6000})
  assert.equal(await frame.getAttribute('sandbox'),'')
  assert.equal(await frame.getAttribute('referrerpolicy'),'no-referrer')
  assert.match(await frame.getAttribute('src'),/^blob:/)
  const doc=frame.contentFrame()
  await doc.getByText('回款复核流程',{exact:true}).first().waitFor()
  assert.equal(await doc.locator('svg.plot').count(),2)
  assert.equal(await doc.locator('.diagram-scroll svg').count(),1)
  assert.equal(await doc.locator('script,object,embed,iframe,form').count(),0)
  await page.screenshot({path:join(out,'uat-html-preview.png')})
  await button(pane,'关闭预览').click()
  await pane.waitFor({state:'detached'})
  pass('HTML 从原生卡片在空沙箱预览，内嵌图谱和统计图可见，说明和数据卡片仍下载')
  const evidence=page.locator('[data-huohuo-evidence]').filter({hasText:'市场概览'}).last()
  await evidence.locator('summary').first().click()
  await evidence.getByRole('button',{name:/对照查看/}).first().click({timeout:6000})
  const sources=page.getByRole('complementary',{name:'数据出处',exact:true})
  await sources.locator('iframe').waitFor({timeout:8000})
  await html.click()
  await frame.waitFor({timeout:6000})
  assert.equal(await sources.count(),0)
  await button(pane,'关闭预览').click()
  pass('数据出处和报告共用右栏，点击文件卡片可直接替换当前出处')

  const editor=page.locator('[contenteditable="true"]').first()
  await editor.fill('交付回放 SVG CPO 产业链图谱')
  await button(page,'发送消息').click()
  const card=cards.filter({hasText:/CPO.*\.svg/})
  await card.waitFor({timeout:30000})
  assert.match(await card.innerText(),/矢量图/)
  const file=await save(button(card,'下载'),'diagram')
  const note=await save(button(card.locator('xpath=following::*[@data-presented-file][1]'),'下载'),'diagram-notes')
  const graph=JSON.parse(note.bytes).blocks[0]
  assert.equal(graph.layout,'industry_chain')
  const offline=await browser.newContext({offline:true,javaScriptEnabled:false})
  try {
    const image=await offline.newPage(), requests=[]
    image.on('request',req=>{if(!req.url().startsWith('file:'))requests.push(req.resourceType())})
    await image.goto(pathToFileURL(file.path).href)
    const svg=image.locator('svg').first()
    assert.equal(await svg.locator('script,foreignObject,iframe,image,style,a').count(),0)
    assert.equal(await svg.locator('[marker-end]').count(),graph.edges.length)
    const labels=await svg.locator('text').allTextContents()
    for(const node of graph.nodes)assert.ok(labels.includes(node.label))
    for(const value of ['模型分析','推断'])assert.ok(labels.some(label=>label.includes(value)))
    assert.deepEqual(requests,[])
    const size=await svg.boundingBox()
    await image.setViewportSize({width:Math.ceil(size.width),height:Math.ceil(size.height)})
    await image.screenshot({path:join(out,'offline-diagram.png')})
  }finally{await offline.close()}
  pass('独立产业链 SVG 与说明对应，禁网络、禁脚本可打开，推断明确标注')
  const open=button(card,'预览')
  const picture=pane.locator('img[alt$=".svg"]')
  const ready=async()=>{
    await picture.waitFor({timeout:6000})
    await picture.evaluate(img=>img.decode())
    assert.match(await picture.getAttribute('src'),/^blob:/)
    assert.equal(await pane.locator('[role="region"] svg,object,iframe,embed').count(),0)
  }
  await page.route('**/api/huohuo/deliverables/download?*',route=>route.fulfill({status:503,body:'fixture'}),{times:1})
  await open.click()
  await pane.getByRole('alert').waitFor({timeout:6000})
  await button(pane,'再试一次').click()
  await ready()
  pass('预览失败可见，在原卡片重试成功')
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:920})
    if(width===390)await open.click()
    await ready()
    assert.equal(await pane.evaluate(el=>el.localName),width===390?'dialog':'aside')
    await page.waitForFunction(()=>document.querySelector('img[alt$=".svg"]')?.width>100)
    const base=await picture.evaluate(img=>img.width)
    await button(pane,'放大').click()
    assert.ok(await picture.evaluate(img=>img.width)>base)
    await button(pane,'缩小').click()
    await button(pane,'原始大小').click()
    assert.ok(await picture.evaluate(img=>img.width===img.naturalWidth))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
    await button(pane,'适应宽度').click()
    assert.ok(await picture.evaluate(img=>img.width<=img.parentElement.clientWidth+1))
    const shot='uat-svg-preview-'+width+'.png'
    await page.screenshot({path:join(out,shot)});report.screenshots.push(shot)
    await page.keyboard.press('Escape')
    await pane.waitFor({state:'detached',timeout:6000})
    assert.ok(await open.evaluate(el=>el===document.activeElement))
    pass(width+'px 预览可缩放与还原，Escape 关闭并返回原卡片')
  }
  await page.setViewportSize({width:1440,height:1000})
  const mention=page.locator('code > button[title$=".svg"]').filter({hasText:'CPO'})
  assert.equal(await mention.getAttribute('title'),await mention.innerText())
  assert.doesNotMatch(await mention.getAttribute('aria-label'),/\.huohuo-deliverables|[/\\]/)
  await mention.click({timeout:6000})
  await ready()
  assert.equal(await picture.getAttribute('alt'),await mention.innerText())
  await page.keyboard.press('Escape')
  await pane.waitFor({state:'detached'})
  assert.ok(await mention.evaluate(el=>el===document.activeElement))
  pass('DSH 正文文件链接定位同轮同一张已登记的图，关闭回到原链接')
  await open.click()
  await ready()
  await button(page,'新对话').first().click()
  await pane.waitFor({state:'detached',timeout:6000})
  await page.getByRole('list',{name:'最近对话'}).locator('li button').filter({hasText:'成果受控验收'}).first().click()
  await card.waitFor({timeout:15000})
  assert.equal(await pane.count(),0)
  assert.deepEqual((await save(button(card,'下载'),'diagram-reopen')).bytes,file.bytes)
  pass('切换对话关闭预览，返回历史对话取回同一张图')
}

async function generalDelivery(kind, input, title) {
  const editor=page.locator('[contenteditable="true"]').first()
  await editor.fill('交付回放 HTML '+kind+' '+input)
  await page.getByRole('button',{name:'发送消息',exact:true}).click()
  await page.getByText('已生成 HTML '+kind+'报告',{exact:false}).last().waitFor({timeout:30000})
  const cards=page.locator('[data-presented-file]')
  const card=cards.filter({hasText:title})
  await card.waitFor({timeout:10000})
  assert.match(await card.innerText(),/研究报告/)
  const detail=card.locator('xpath=following::*[@data-presented-file][1]')
  assert.match(await detail.innerText(),/交付说明\.json/)
  const download=card.getByRole('button',{name:'下载',exact:true})
  const noteDownload=detail.getByRole('button',{name:'下载',exact:true})
  const file=await save(download,kind)
  const notes=await save(noteDownload,kind+'-notes')
  const meta=JSON.parse(notes.bytes)
  assert.equal(meta.content_kind,'report')
  assert.ok(meta.title.includes(title))
  await checkGeneralReport(kind,file,meta)
  if(kind==='图文'){
    await page.route('**/api/huohuo/deliverables/download?*',route=>route.fulfill({status:503,body:'fixture unavailable'}),{times:1})
    await download.click()
    const retry=await save(card.getByRole('button',{name:'重试下载',exact:true}),kind+'-retry')
    assert.deepEqual(retry.bytes,file.bytes)
    assert.equal(await card.count(),1)
    pass('图文报告临时下载失败后原卡片重试，主件未改变')
  }
  await page.reload()
  await page.getByRole('list',{name:'最近对话'}).locator('li button').filter({hasText:'成果受控验收'}).first().click()
  await card.waitFor({timeout:15000})
  await page.waitForFunction(()=>!document.querySelector('[data-huohuo-conversation]')?.hasAttribute('data-history-transition'))
  assert.deepEqual((await save(download,kind+'-reload')).bytes,file.bytes)
  assert.deepEqual((await save(noteDownload,kind+'-notes-reload')).bytes,notes.bytes)
  pass(kind+'报告刷新后仍能取回各自的 HTML 与配套说明')
}

try{
 await enter()
 await page.getByRole('button',{name:'我的委托',exact:true}).click();await page.getByRole('button',{name:'对话',exact:true}).first().click();
 pass('通过当前认证入口进入真实火火首页')
 await page.waitForTimeout(750) // 等待现有首页入场与会话创建完成，避免在旧输入框上填草稿。
 for(const format of ['HTML','CSV','JSON','Excel']){
  const editor=page.locator('[contenteditable="true"]').first();await editor.fill('交付回放 '+format);await page.getByRole('button',{name:'发送消息',exact:true}).click()
  if(format==='HTML'){
   const question=page.locator('[data-question-key] > section')
   await question.getByRole('radio',{name:/沪深300/}).click()
   await question.getByRole('button',{name:/提交/}).click()
  }
  await page.getByText(`已生成 ${format.toUpperCase()} 合成研究成果`,{exact:false}).last().waitFor({timeout:30000})
  const cards=page.locator('[data-presented-file]')
  const mainCard=cards.filter({hasText:format==='HTML'?/\.html/:format==='Excel'?/\.xlsx/:format==='CSV'?/\.csv/:/研究数据明细.*\.json/}).last()
  await mainCard.waitFor({timeout:10000})
  assert.equal(await mainCard.locator(':scope > button').isVisible(),false,'下载卡片不显示未接入的侧边预览动作')
  if(format!=='HTML'){
   const refs=page.locator('code > button').filter({hasText:/研究数据明细-|交付说明\.json/})
   await refs.last().waitFor({timeout:6000})
   for(const [i,card] of [[-2,mainCard],[-1,cards.last()]]){
    const ref=refs.nth(i)
    assert.equal(await ref.getAttribute('title'),await ref.innerText())
    assert.doesNotMatch(await ref.getAttribute('aria-label'),/\.huohuo-deliverables|[/\\]/)
    await ref.click()
    assert.ok(await card.getByRole('button',{name:'下载',exact:true}).evaluate(el=>el===document.activeElement))
   }
   pass(format+' 正文主文件及同名说明链接均定位到本轮下载，提示和读屏名称不暴露路径')
  }
  const main=await save(mainCard.getByRole('button',{name:'下载',exact:true}),format)
  const notes=await save(cards.last().getByRole('button',{name:'下载',exact:true}),format+'-notes')
  const metadata=JSON.parse(notes.bytes.toString());assert.equal(metadata.content_kind,'evidence');assert.equal(metadata.format,format==='Excel'?'xlsx':format.toLowerCase())
  if(format==='HTML'){
   await verifyOfflineReport(main,metadata)
   const download=mainCard.getByRole('button',{name:'下载',exact:true})
   await page.route('**/api/huohuo/deliverables/download?*',route=>route.fulfill({status:503,body:'fixture unavailable'}),{times:1})
   await download.click()
   const recovered=await save(mainCard.getByRole('button',{name:'重试下载',exact:true}),'HTML-retry')
   assert.deepEqual(recovered.bytes,main.bytes)
   assert.equal(await cards.count(),2)
   pass('HTML 下载失败后从原卡片重试，文件内容一致且未重复生成')
  }
  else {
   assert.equal(metadata.title,'研究数据明细')
   assert.equal(metadata.columns[0].name,'研究明细')
   assert.deepEqual(metadata.columns[0].columns[2],{key:'price',label:'价格',type:'number'})
   assert.doesNotMatch(notes.bytes.toString(),/银行研究成果|对比数据|明确合成验收资料/)
   assert.deepEqual(metadata.content_upstreams,['eastmoney'])
   assert.deepEqual(metadata.sources[metadata.evidence_ids[0]].content_upstreams,['eastmoney'])
   assert.equal('data' in metadata.sources[metadata.evidence_ids[0]],false)
   assert.ok(!notes.bytes.includes('PRIVATE-SUPPLIER-RESPONSE'))
   assert.ok(!main.bytes.includes('PRIVATE-SUPPLIER-RESPONSE'))
   }
  if(format==='JSON'){
    const data=JSON.parse(main.bytes.toString())
    assert.equal('data' in data.sources[metadata.evidence_ids[0]],false)
    assert.equal(data.tables[0].rows[0].code,'000001')
    assert.equal(data.tables[0].rows[0].cost,null)
    assert.equal(data.tables[0].rows[1].cost,0)
  }
  else if(format!=='HTML') execFileSync(config.python,['-c',format==='Excel'?`import sys,openpyxl
w=openpyxl.load_workbook(sys.argv[1]);s=w['研究明细'];assert '对比数据' not in w.sheetnames;assert s['A2'].value=='000001';assert s['D2'].value is None;assert s['D3'].value==0;assert s['G2'].data_type=='s';assert s['G2'].value=='=1+1';assert s['E2'].number_format=='0.00%';assert s.freeze_panes=='A2'`:`import sys,csv
r=list(csv.reader(open(sys.argv[1],encoding='utf-8-sig',newline='')));assert r[1][0]=="'000001";assert r[1][3]=='';assert r[2][3]=='0';assert r[1][6]=="'=1+1"`,main.path])
  pass(format+'：真实聊天加载 Skill、读取证据、生成并下载，解析核对内容与未知值')
  await page.screenshot({path:join(out,`uat-${format}-1440-light.png`),fullPage:true});report.screenshots.push(`uat-${format}-1440-light.png`)
  const hash=createHash('sha256').update(main.bytes).digest('hex')
  await page.reload();await page.locator('[contenteditable="true"]').first().waitFor();await page.waitForTimeout(1000)
  await page.getByRole('list', { name: '最近对话' }).locator('li button').filter({hasText:'成果受控验收'}).first().click();await mainCard.waitFor({timeout:15000})
  await page.waitForFunction(()=>!document.querySelector('[data-huohuo-conversation]')?.hasAttribute('data-history-transition'))
  const again=await save(mainCard.getByRole('button',{name:'下载',exact:true}),format+'-reload')
  assert.equal(createHash('sha256').update(again.bytes).digest('hex'),hash);pass(format+'：刷新后同一成果字节不变')
 }
 await generalDelivery('图文','销售额和回款请分开核对。','渠道复盘')
 await generalDelivery('文字','客户收到货后，通常要等多久才会付款？','调研访谈提纲')
 await checkPreviews()
 {
  const editor=page.locator('[contenteditable="true"]').first();await editor.fill('交付回放 Excel 回查展示回归');await page.getByRole('button',{name:'发送消息',exact:true}).click()
  const excelCards=page.locator('[data-presented-file]').filter({hasText:/\.xlsx/})
  await page.waitForFunction(() => document.querySelectorAll('[data-presented-file]').length >= 16, null, {timeout:30000})
  await page.waitForTimeout(500)
  const visibleText=await page.locator('body').innerText()
  assert.equal(visibleText.includes('<file_cards>'),false,'不应显示空 file_cards 占位标签')
  assert.equal(visibleText.includes('图片无法预览'),false,'非图片成果不应触发图片无法预览提示')
  assert.equal(visibleText.includes('Image preview unavailable'),false,'非图片成果不应触发英文破图提示')
  await save(excelCards.last().getByRole('button',{name:'下载',exact:true}),'quirk-guarded')
  pass('模型偶发输出 file_cards 标签或非图片链接时，前端自动隐藏且下载卡片正常')
 }
 for(const width of [1024,768,390]){
  await page.setViewportSize({width,height:900});assert.ok(await page.getByRole('button',{name:'下载',exact:true}).count()>=6)
  await page.waitForTimeout(750) // 检查稳定布局；历史入场与响应跟随动画最长约 600ms。
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  assert.ok(await page.evaluate(()=>{
    const mascot=document.querySelector('[data-huohuo-companion]')?.getBoundingClientRect()
    const file=[...document.querySelectorAll('[data-presented-file]')].findLast(e=>e.textContent.includes('.xlsx'))?.getBoundingClientRect()
    return !mascot||!file||mascot.right<=file.left||mascot.left>=file.right||mascot.bottom<=file.top||mascot.top>=file.bottom
  }),'稳定布局下火火不能遮挡成果卡片')
  await page.screenshot({path:join(out,`uat-${width}-light.png`),fullPage:true});report.screenshots.push(`uat-${width}-light.png`);pass(width+'px 下载操作保留且页面无横向溢出')
 }
 await page.setViewportSize({width:1440,height:1000});await page.emulateMedia({colorScheme:'dark'});await page.waitForTimeout(750)
 const contrast=await page.locator('[data-presented-file]').last().evaluate(e=>{
  const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4})
  const lum=s=>rgb(s).reduce((n,v,i)=>n+v*[0.2126,0.7152,0.0722][i],0)
  const style=getComputedStyle(e),a=lum(style.color),b=lum(style.backgroundColor)
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)
 });assert.ok(contrast>=4.5,'深色文件名对比度不足：'+contrast);pass('深色交付卡片文件名对比度符合 4.5:1')
 await page.screenshot({path:join(out,'uat-1440-dark.png'),fullPage:true});report.screenshots.push('uat-1440-dark.png')
 const first=page.locator('[data-presented-file]').filter({hasText:/\.xlsx/}).last().getByRole('button',{name:'下载',exact:true})
 await page.route('**/api/huohuo/deliverables/download?*',route=>route.fulfill({status:503,body:'fixture download unavailable'}))
 await first.click();await page.getByText('下载失败，请重试；成果可能已缺失。',{exact:true}).waitFor();pass('下载失败可见且不重做研究')
 await page.screenshot({path:join(out,'uat-download-failure.png'),fullPage:true});report.screenshots.push('uat-download-failure.png')
 await page.unroute('**/api/huohuo/deliverables/download?*')
 await save(page.getByRole('button',{name:'重试下载',exact:true}),'retry');pass('重试下载同一成果成功')
 // 移动的仅是本脚本新建实例内最后一份主成果，随后立即恢复。
 const dirs=await import('node:fs/promises').then(m=>m.readdir(join(runtime.instance,'.huohuo-deliverables')))
 const manifests=await Promise.all(dirs.filter(x=>!x.startsWith('.')).map(async x=>JSON.parse(await readFile(join(runtime.instance,'.huohuo-deliverables',x,'manifest.json'),'utf8'))))
 const latest=manifests.sort((a,b)=>a.public.created_at.localeCompare(b.public.created_at)).at(-1)
 const source=join(runtime.instance,'.huohuo-deliverables',latest.public.id,latest.file.filename);await rename(source,source+'.uat-missing')
 try{await first.click();await page.getByText('下载失败，请重试；成果可能已缺失。',{exact:true}).waitFor();pass('源文件缺失明确失败，不下载残件')}finally{await rename(source+'.uat-missing',source)}
 const unauth=await browser.newContext();const rejected=await unauth.request.get(`http://127.0.0.1:${runtime.web}/api/huohuo/deliverables/download?id=${latest.public.id}`);assert.ok([401,403].includes(rejected.status()));await unauth.close();pass('未登录浏览器不能下载成果')
 const forbidden=await context.request.get(`http://127.0.0.1:${runtime.web}/api/huohuo/deliverables/download?id=../../business.sqlite`);assert.equal(forbidden.status(),400);pass('认证后仍拒绝任意路径')
 if(process.argv.includes('--before-restart')){
  // Bind the next check to the actual browser downloads, before revoking the source.
  await save(page.locator('[data-presented-file]').last().getByRole('button',{name:'下载',exact:true}),'replay-notes')
  const files=manifests.map(({public:{id},file,metadata})=>{
   for(const part of [file,metadata])assert.ok(report.files.some(item=>item.sha256===part.sha256))
   return {id,filename:file.filename,sha256:file.sha256,metadataSha256:metadata.sha256}
  })
  assert.equal(files.length,8)
  await writeFile(join(out,'restart-baseline.json'),JSON.stringify({instance:runtime.instance,files}),{mode:0o600})
  pass('已记录八份主文件和交付说明的下载摘要，保留来源供重启检查')
 }else{
  await button('设置').first().click()
  await button('资料源').first().click()
  const source=page.getByRole('region',{name:'行情与基础数据源'})
  await switchSource(connectionRow(source,'AKShare 聚合公开接口'),false)
  await page.keyboard.press('Escape')
  for(const part of ['file','metadata']){
   const denied=await context.request.get(new URL('/api/huohuo/deliverables/download?id='+latest.public.id+'&part='+part,runtime.launchUrl).href)
   assert.ok(!denied.ok())
  }
  await page.getByRole('button',{name:'重试下载',exact:true}).click()
  await page.getByText('下载失败，请重试；成果可能已缺失。',{exact:true}).waitFor()
  pass('停用后原卡片、旧主文件地址和交付说明均不可下载')
 }
 assert.deepEqual(errors,[]);pass('浏览器无 pageerror');report.status='passed'
}catch(error){report.status='failed';report.error=String(error);report.visible_text=(await page.locator('body').innerText()).slice(-5000);await page.screenshot({path:join(out,'uat-failure.png'),fullPage:true});throw error}
finally{await browser.close();await writeFile(join(out,'uat-report.json'),JSON.stringify(report,null,2))}
