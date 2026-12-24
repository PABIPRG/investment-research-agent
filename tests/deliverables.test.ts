import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeliverableTools, deliverablePromptSection } from '../product/chat/deliverable-tools.js'
import { createDeliverableDownload } from '../product/ui/deliverables/bridge.js'
import { readDeliveredFile, previewKind } from '../product/ui/deliverables/file.js'
import { deliveryRecorder } from '../product/chat/deliverable-events.js'
import {
  deliverableTitleVariants,
  isDeliverableImageMisrender,
  isDeliverableNonImageTarget,
  isLiteralFileCardsPlaceholder,
} from '../product/ui/deliverables/prose-guard.js'

const id = 'a'.repeat(64)
const base = 'http://127.0.0.1:18930'
const exec = () => ({ agent: { session: { id: 'chat' } }, callId: 'c1', signal: new AbortController().signal }) as any

test('卡片预览只从交付事件取件，扩展名与媒体类型必须一致', async (t) => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const calls: string[] = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return new Response('<svg/>', { headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent('图谱-01234567.svg'),
    } })
  }
  const signal = new AbortController().signal
  const query = 'sessionId=chat&seq=1&index=0'
  const file = await readDeliveredFile('api/present.open?' + query, signal)
  assert.equal(file.filename, '图谱-01234567.svg')
  assert.equal(previewKind(file), 'svg')
  const html = new Blob(['<p>OK</p>'], { type: 'text/html;charset=utf-8' })
  assert.equal(previewKind({ filename: '报告.html', blob: html }), 'html')
  assert.equal(previewKind({ filename: '报告.svg', blob: html }), undefined)
  assert.equal(previewKind({ filename: '说明.json', blob: html }), undefined)
  assert.equal(previewKind({ ...file, filename: '报告.html' }), undefined)
  for (const bad of ['id=' + id, 'path=anything', query + '&seq=2', query + '&path=x', 'seq=1&index=0']) {
    await assert.rejects(readDeliveredFile('api/present.open?' + bad, signal))
  }
  assert.deepEqual(calls, ['/api/huohuo/deliverables/download?' + query])
})

test('成果工具绑定可信会话和调用，不开放路径；仅成功回执登记交付', async (t) => {
  const previous = globalThis.fetch
  t.after(() => { globalThis.fetch = previous })
  const calls: any[] = [], delivered: any[] = []
  globalThis.fetch = async (url, init) => {
    calls.push([url, JSON.parse(init!.body as string)])
    return Response.json({
      id,
      filename: '研究-aaaaaaaa.xlsx',
      title: '研究',
      format: 'xlsx',
      bytes: 128,
      file_path: '/workspace/file.xlsx',
      metadata_path: '/workspace/交付说明.json',
      download_url: `/api/huohuo/deliverables/download?id=${id}&part=file`,
      metadata_url: `/api/huohuo/deliverables/download?id=${id}&part=metadata`,
    })
  }
  const [tool, read] = createDeliverableTools(base, 'test-secret', (_exec, file) => delivered.push(file))
  const spec = { format: 'json', title: '研究', content_kind: 'model_analysis', evidence_ids: [], limitations: '未核验', tables: [] }
  const created = await tool.execute(spec, exec()) as any
  assert.equal(created.ok, true)
  assert.equal(created.file.filename, '研究-aaaaaaaa.xlsx')
  assert.equal('file_path' in created.file, false)
  assert.equal('metadata_path' in created.file, false)
  assert.equal('download_url' in created.file, false)
  assert.equal('metadata_url' in created.file, false)
  assert.equal(delivered[0].file_path, '/workspace/file.xlsx')
  assert.deepEqual(calls[0][1], { session_id: 'chat', call_id: 'c1', spec })
  assert.equal(delivered.length, 1)
  const analysis = (value: unknown) => ({ ...spec, tables: [{ name: '概览',
    columns: [{ key: 'size', label: '覆盖数量', type: 'number' }], rows: [{ size: value }] }] })
  await assert.rejects(tool.execute(analysis(48.9521), exec()))
  await assert.rejects(tool.execute(analysis({ calculation: 'price', evidence_id: id }), exec()))
  assert.equal(calls.length, 1)
  await assert.rejects(tool.execute({ ...spec, path: '/tmp/secrets' }, exec()))
  await assert.rejects(tool.execute(spec, { ...exec(), agent: undefined }))
  const inspected = await read.execute({ id }, exec()) as any
  assert.equal('file_path' in inspected.file, false)
  assert.equal('download_url' in inspected.file, false)
  assert.deepEqual(calls[1][1], { session_id: 'chat', id })
  const checked = analysis({ calculation: 'covered_count', evidence_id: id })
  await tool.execute(checked, exec())
  assert.deepEqual(calls[2][1].spec, checked)
  globalThis.fetch = async () => Response.json({ detail: '失败' }, { status: 400 })
  assert.equal((await tool.execute(spec, exec()) as any).ok, false)
  assert.equal(delivered.length, 3)
  globalThis.fetch = async () => { throw Error('connection interrupted') }
  const unknown = await tool.execute(spec, exec()) as any
  assert.equal(unknown.error, 'submission_unknown')
  assert.equal(unknown.source_call_id, 'c1')
  assert.equal(delivered.length, 3)
  globalThis.fetch = async () => Response.json({ error: 'internal_error' }, { status: 500 })
  assert.equal((await tool.execute(spec, exec()) as any).error, 'submission_unknown')
})

test('HTML 指数走势只交付证据生成的静态文件，下载保留附件限制', async (t) => {
  const previous = globalThis.fetch
  t.after(() => { globalThis.fetch = previous })
  const file = { id, filename: '指数走势-aaaaaaaa.html', format: 'html', content_kind: 'evidence',
    bytes: 6, file_path: '/workspace/file.html', metadata_path: '/workspace/交付说明.json' }
  const delivered: unknown[] = []
  const [tool] = createDeliverableTools(base, 'test-secret', (_exec, saved) => delivered.push(saved))
  const spec = { format: 'html', title: '指数走势', content_kind: 'evidence', evidence_ids: ['ev1'], limitations: '合成回放' }
  globalThis.fetch = async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/deliverables/create')
    assert.deepEqual(JSON.parse(init!.body as string), { session_id: 'chat', call_id: 'c1', spec })
    return Response.json(file)
  }
  await assert.rejects(tool.execute({ ...spec, html: '<script>1</script>' }, exec()))
  const result = await tool.execute(spec, exec()) as any
  assert.equal(result.ok, true)
  assert.equal(result.file.filename, file.filename)
  assert.equal('file_path' in result.file, false)
  assert.deepEqual(delivered, [file])
  const bridge = createDeliverableDownload(base, 'test-secret', async () =>
    `/workspace/.huohuo-deliverables/${id}/${file.filename}`)
  globalThis.fetch = async () => new Response('<html>', { headers: {
    'Content-Length': '6', 'Content-Type': 'text/html; charset=utf-8',
    'Content-Disposition': "attachment; filename*=UTF-8''chart.html",
    'Content-Security-Policy': "sandbox; default-src 'none'",
  } })
  const response = await bridge(new Request('http://localhost/api/huohuo/deliverables/download?sessionId=chat&seq=1&index=0'))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Disposition')!, /^attachment;/)
  assert.equal(response.headers.get('Content-Security-Policy'), "sandbox; default-src 'none'")
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.ok(deliverableTitleVariants(file.filename).includes('指数走势'))
  assert.equal(isDeliverableNonImageTarget('https://example.org/photo.html'), false)
  assert.equal(isDeliverableNonImageTarget(file.filename), true)
})

test('通用报告只从直接用户消息核对用户原话，混排不会将模型文字升级为证据', async (t) => {
  const previous = globalThis.fetch
  t.after(() => { globalThis.fetch = previous })
  const [tool] = createDeliverableTools(base, 'test-secret')
  const context = exec()
  context.agent.session.deriveMessages = () => [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '请引用「注意回款」。东区 8%，西区 -3%。' }] },
    { role: 'user', source: { kind: 'huohuo-selection-reference' }, content: [{ type: 'text', text: '自动附加上下文' }] },
    { role: 'assistant', source: { kind: 'assistant' }, content: [{ type: 'text', text: '模型意见' }] },
  ]
  const source = { type: 'paragraph', origin: 'user_provided', text: '注意回款' }
  const table = { name: '目标', origin: 'user_provided', source_text: '东区 8%，西区 -3%',
    columns: [{ key: 'label', label: '区域', type: 'text' }, { key: 'rate', label: '目标', type: 'percent' }],
    rows: [{ label: '东区', rate: .08 }, { label: '西区', rate: -.03 }] }
  const spec = { format: 'html', title: '经营速览', content_kind: 'report', evidence_ids: [],
    limitations: '合成', tables: [table], blocks: [source, { type: 'bar', table: '目标', x: 'label', y: ['rate'] },
      { type: 'paragraph', origin: 'model_analysis', text: '请核对本期数据' }] }
  let calls = 0
  globalThis.fetch = async (_url, init) => {
    calls++
    assert.deepEqual(JSON.parse(init!.body as string).spec, spec)
    return Response.json({ id, filename: '经营速览-aaaaaaaa.html', format: 'html', content_kind: 'report' })
  }
  assert.equal((await tool.execute(spec, context) as any).ok, true)
  for (const text of ['自动附加上下文', '模型意见', '未曾输入']) {
    const result = await tool.execute({ ...spec, blocks: [{ ...source, text }] }, context) as any
    assert.equal(result.ok, false)
    assert.match(result.message ?? result.detail ?? result.error, /用户|原文/)
  }
  assert.equal((await tool.execute({ ...spec, tables: [{ ...table, source_text: '未曾输入' }] }, context) as any).ok, false)
  await assert.rejects(tool.execute({ ...spec, blocks: [{ ...source, css: 'body{}' }] }, context))
  await assert.rejects(tool.execute({ ...spec, blocks: [{ type: 'script' }] }, context))
  assert.equal(calls, 1)
})

test('独立与内嵌图谱走同一交付协议，只允许结构化图形并核对用户摘录', async (t) => {
  const previous = globalThis.fetch
  t.after(() => { globalThis.fetch = previous })
  const [tool] = createDeliverableTools(base, 'test-secret')
  const context = exec()
  context.agent.session.deriveMessages = () => [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '流程从申请到复核' }] },
  ]
  const graph = { type: 'diagram', layout: 'flowchart', origin: 'user_provided', source_text: '从申请到复核',
    nodes: [{ id: 'a', label: '申请' }, { id: 'b', label: '复核', shape: 'decision' }],
    edges: [{ from: 'a', to: 'b', label: '下一步' }] }
  const spec = { format: 'svg', title: '处理流程', content_kind: 'report', blocks: [graph],
    evidence_ids: [], limitations: '合成' }
  let requests = 0
  globalThis.fetch = async (_url, init) => {
    requests++
    const { session_id, spec: input } = JSON.parse(init!.body as string)
    assert.equal(session_id, 'chat')
    assert.deepEqual(input.blocks, [graph])
    return Response.json({ id, filename: '处理流程-aaaaaaaa.' + input.format, format: input.format,
      content_kind: 'report', file_path: '/private/file.svg', metadata_path: '/private/notes' })
  }
  for (const format of ['html', 'svg']) {
    const result = await tool.execute({ ...spec, format }, context) as any
    assert.equal(result.ok, true)
    assert.equal(result.file.format, format)
    assert.ok(!JSON.stringify(result).includes('/private/'))
  }
  const fake = await tool.execute({ ...spec, blocks: [{ ...graph, source_text: '未提供' }] }, context) as any
  assert.equal(fake.ok, false)
  for (const update of [{ svg: '<svg />' }, { nodes: [{ id: 'a', label: 'x', href: 'file:///abc' }] }]) {
    await assert.rejects(tool.execute({ ...spec, blocks: [{ ...graph, ...update }] }, context))
  }
  assert.equal(requests, 2)
  assert.match(deliverablePromptSection, /SVG/)
  assert.equal(isDeliverableImageMisrender('图片无法预览 · 普通插画.svg', []), false)
  assert.ok(deliverableTitleVariants('处理流程-aaaaaaaa.svg').includes('处理流程'))
})

test('下载只读已认证成果，事件坐标绑定原会话；拒绝额外参数和任意路径', async (t) => {
  const previous = globalThis.fetch
  t.after(() => { globalThis.fetch = previous })
  const requests: any[] = []
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init!.body as string))
    return new Response('abc', { headers: { 'Content-Length': '3', 'Content-Disposition': "attachment; filename*=UTF-8''test.csv", 'Content-Type': 'text/csv' } })
  }
  const bridge = createDeliverableDownload(base, 'never-render-token', async (session, seq, index) => {
    assert.deepEqual([session, seq, index], ['chat', 42, 0])
    return `/workspace/.huohuo-deliverables/${id}/test.csv`
  })
  const request = (query: string) => new Request(`http://localhost/api/huohuo/deliverables/download?${query}`)
  const result = await bridge(request('sessionId=chat&seq=42&index=0'))
  assert.equal(result.status, 200)
  assert.equal(await result.text(), 'abc')
  assert.deepEqual(requests, [{ id, part: 'file', session_id: 'chat' }])
  assert.equal(result.headers.get('Cache-Control'), 'no-store')
  assert.equal(result.headers.get('Authorization'), null)
  for (const query of ['id=../business.sqlite', `id=${id}&path=/tmp/a`, `id=${id}&id=${id}`, `id=${id}&sessionId=chat`, 'sessionId=chat&seq=-1&index=0', `id=${id}&part=secrets`]) {
    assert.equal((await bridge(request(query))).status, 400)
  }
  globalThis.fetch = async () => new Response('truncated', { headers: { 'Content-Length': '99' } })
  assert.equal((await bridge(request(`id=${id}`))).status, 502)
  globalThis.fetch = async () => { throw Error('private failure /tmp/secret') }
  const failure = await bridge(request(`id=${id}`))
  assert.equal(failure.status, 503)
  assert.ok(!(await failure.text()).includes('secret'))
})

test('交付适配只发布自身成功成果，不信任任意工具输出，遵守 DSH 轮次协议', () => {
  let listener: any
  const events: any[] = []
  const context = {
    on: (_event: string, callback: any) => { listener = callback },
    sessionProjections: { stateOf: () => ({ lastTurn: 2, openTurnStartSeq: 1 }) },
  }
  const record = deliveryRecorder(context as any)
  const run = exec()
  run.agent.session.append = (...args: any[]) => events.push(args)
  const file = { id, filename: 'a.csv', file_path: '/files/a.csv', metadata_path: '/files/交付说明.json', content_kind: 'evidence', bytes: 20 } as any
  listener(run, { isError: false })
  assert.equal(events.length, 0)
  record(run, file); listener(run, { isError: true })
  assert.equal(events.length, 0)
  record(run, file); listener(run, { isError: false })
  assert.equal(events.length, 1)
  assert.equal(events[0][0], 'deliverables/presented')
  assert.equal(events[0][1].turn, 2)
  assert.deepEqual(events[0][1].files.map((f: any) => f.path), [file.file_path, file.metadata_path])
  listener(run, { isError: false }); assert.equal(events.length, 1)
  record(run, { ...file, content_kind: 'report' }); listener(run, { isError: false })
  assert.match(events[1][1].files[0].description, /研究报告/)
  assert.doesNotMatch(events[1][1].files[0].description, /模型整理|原始资料/)
})

test('新版 DSH 从 agents 读取当前轮次，未打开的轮次不展示成果', () => {
  let listener: any
  const events: any[] = []
  const run = exec()
  run.agent.session.append = (...args: any[]) => events.push(args)
  const turn = { lastTurn: 7, openTurnStartSeq: null as number | null }
  const record = deliveryRecorder({
    on: (_: string, fn: any) => { listener = fn },
    get: (name: string) => name === 'agents' ? { turnBoundaryOf: () => turn } : undefined,
    sessionProjections: { stateOf: () => assert.fail('不使用废弃的投影键') },
  } as any)
  for (const seq of [null, 12]) {
    turn.openTurnStartSeq = seq
    record(run, { file_path: '/files/a.csv', metadata_path: '/files/a.json' } as any)
    listener(run, { isError: false })
  }
  assert.equal(events.length, 1)
  assert.equal(events[0][1].turn, 7)
})

test('成果展示守卫精确识别空 file_cards 标签与非图片成果破图提示，不影响真实图片提示', () => {
  assert.ok(deliverablePromptSection.includes('禁止使用 Markdown 图片语法'))
  assert.equal(isLiteralFileCardsPlaceholder('<file_cards> </file_cards>'), true)
  assert.equal(isLiteralFileCardsPlaceholder('<file_cards></file_cards>'), true)
  assert.equal(isLiteralFileCardsPlaceholder('正常说明 <file_cards> 混排正文'), false)
  const variants = deliverableTitleVariants(
    '贵州茅台600519行情快照整理-562ef045.xlsx\n原始资料 · 6968 字节\n下载\n交付说明.json',
  )
  assert.ok(variants.includes('贵州茅台600519行情快照整理'))
  assert.equal(
    isDeliverableImageMisrender('图片无法预览 · 贵州茅台600519行情快照整理', variants),
    true,
  )
  assert.equal(
    isDeliverableImageMisrender('Image preview unavailable · 银行研究成果.xlsx', []),
    true,
  )
  assert.equal(isDeliverableImageMisrender('图片无法预览 · 营收趋势图.png', variants), false)
  assert.equal(
    isDeliverableNonImageTarget('http://127.0.0.1:18387/api/file?path=%2Ftmp%2Fa.xlsx'),
    true,
  )
  assert.equal(isDeliverableNonImageTarget('http://127.0.0.1:18387/api/file?path=%2Ftmp%2Fa.png'), false)
})
