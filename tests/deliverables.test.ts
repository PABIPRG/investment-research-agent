import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeliverableTools, deliverablePromptSection } from '../product/chat/deliverable-tools.js'
import { createDeliverableDownload } from '../product/ui/deliverables/bridge.js'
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
  await assert.rejects(tool.execute({ ...spec, path: '/tmp/secrets' }, exec()))
  await assert.rejects(tool.execute(spec, { ...exec(), agent: undefined }))
  const inspected = await read.execute({ id }, exec()) as any
  assert.equal('file_path' in inspected.file, false)
  assert.equal('download_url' in inspected.file, false)
  assert.deepEqual(calls[1][1], { session_id: 'chat', id })
  globalThis.fetch = async () => Response.json({ detail: '失败' }, { status: 400 })
  assert.equal((await tool.execute(spec, exec()) as any).ok, false)
  assert.equal(delivered.length, 2)
  globalThis.fetch = async () => { throw Error('connection interrupted') }
  const unknown = await tool.execute(spec, exec()) as any
  assert.equal(unknown.error, 'submission_unknown')
  assert.equal(unknown.source_call_id, 'c1')
  assert.equal(delivered.length, 2)
  globalThis.fetch = async () => Response.json({ error: 'internal_error' }, { status: 500 })
  assert.equal((await tool.execute(spec, exec()) as any).error, 'submission_unknown')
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
