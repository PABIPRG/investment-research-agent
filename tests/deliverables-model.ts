/** 固定受控模型，仅用于 PAB-67 独立实例，不配置真实 provider。 */
import assert from 'node:assert/strict'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { checkFixtureWorkspace, nativeFixture, type FixtureWorkspaces } from './native-file-fixture.js'
export const inject = ['llm']

const chain = {
  format: 'svg', content_kind: 'report', title: 'CPO 产业链图谱（合成样本）',
  evidence_ids: [], limitations: '示意图仅描述技术环节，不代表特定企业的实际供应关系。虚线表示推断。',
  blocks: [{
    type: 'diagram', layout: 'industry_chain', origin: 'model_analysis',
    nodes: [
      { id: 'light', group: '上游 · 器件', label: '光源与驱动', detail: '提供光信号与电驱动' },
      { id: 'chip', group: '上游 · 器件', label: '交换芯片', detail: '处理与转发数据' },
      { id: 'lens', group: '上游 · 器件', label: '光纤阵列', detail: '连接片上光路与外部光纤' },
      { id: 'engine', group: '中游 · 集成', label: '光引擎', detail: '电信号与光信号转换' },
      { id: 'package', group: '中游 · 集成', label: '共封装', detail: '缩短高速电信号传输距离' },
      { id: 'attach', group: '中游 · 集成', label: '光耦合与连接', detail: '对准、固定与封装测试' },
      { id: 'system', group: '下游 · 应用', label: '数据中心交换机', detail: '关注端口密度、功耗与可维护性' },
      { id: 'network', group: '下游 · 应用', label: '集群互连', detail: '结合带宽与链路可靠性评估' },
    ],
    edges: [
      { from: 'light', to: 'engine', label: '供光' },
      { from: 'chip', to: 'package', label: '共同封装' },
      { from: 'lens', to: 'attach', label: '光路对准' },
      { from: 'engine', to: 'system', label: '光电转换' },
      { from: 'package', to: 'system' },
      { from: 'attach', to: 'network', inferred: true },
    ],
  }],
}

function mixedReport(evidence_id: string) {
  return {
    format: 'html', content_kind: 'report', title: '渠道复盘 · 销售与回款（合成样本）',
    evidence_ids: [evidence_id], limitations: '演示使用合成数据。销售与回款统计时点不同，金额差不能直接当作逾期欠款。',
    tables: [
      { name: '周度明细', origin: 'evidence', evidence_id, records_path: ['data', 'records'], columns: [
        { key: 'date', label: '统计日期', type: 'date' },
        { key: 'volume', label: '门店', type: 'number', unit: '家' },
        { key: 'amount', label: '销售额', type: 'number', unit: '万元' },
        { key: 'value', label: '回款', type: 'number', unit: '万元' },
      ] },
      { name: '区域明细', origin: 'evidence', evidence_id, records_path: ['data', 'records'], columns: [
        { key: 'metric', label: '区域', type: 'text' }, { key: 'rate', label: '销售额同比', type: 'percent' },
      ] },
    ],
    blocks: [
      { type: 'paragraph', title: '本期观察', origin: 'model_analysis',
        text: '最近的销售额和回款都达到本期高点。门店数量也在增加，判断单店表现还需要可比门店数据。' },
      { type: 'metrics', title: '最近概况', table: '周度明细', row: 0, columns: ['amount', 'value', 'volume'] },
      { type: 'line', title: '每周销售与回款', table: '周度明细', x: 'date', y: ['amount', 'value'] },
      { type: 'bar', title: '各区域销售额同比', table: '区域明细', x: 'metric', y: ['rate'] },
      { type: 'paragraph', title: '统计口径', origin: 'user_provided', text: '销售额和回款请分开核对。' },
      { type: 'table', table: '周度明细' },
      { type: 'diagram', title: '回款复核流程', layout: 'flowchart', origin: 'model_analysis',
        nodes: [
          { id: 'invoice', label: '核对发票与合同', shape: 'terminal' },
          { id: 'received', label: '款项到账？', shape: 'decision' },
          { id: 'check', label: '登记入账日期' },
          { id: 'follow', label: '跟进未收款原因' },
        ],
        edges: [
          { from: 'invoice', to: 'received' }, { from: 'received', to: 'check', label: '是' },
          { from: 'received', to: 'follow', label: '否' }, { from: 'follow', to: 'received', label: '更新进度' },
        ] },
    ],
  }
}

const textReport = {
  format: 'html', content_kind: 'report', title: '调研访谈提纲（合成样本）', evidence_ids: [],
  limitations: '访谈准备材料，尚未采集实际反馈。',
  blocks: [
    { type: 'paragraph', title: '访谈问题', origin: 'user_provided', text: '客户收到货后，通常要等多久才会付款？' },
    { type: 'paragraph', title: '追问思路', origin: 'model_analysis',
      text: '请对方以最近到账的订单为例，从签收开始回顾开票、验收、对账和付款的日期。\n\n如果某个环节比合同约定更久，再追问发生了什么、由谁跟进，以及当时如何解决。' },
  ],
}
export function apply(ctx: Context) {
  assert.ok(process.env.HUOHUO_SKILLS_PROOF, '仅允许隔离验收')
  ctx.llm.registerAdapter(['huohuo-skills-fixture'], createDeliverablesAdapter())
}
export function createDeliverablesAdapter(workspaces?: FixtureWorkspaces) {
  class Fixture extends LlmAdapter {
    async listModels(provider: string) { return [{ provider, id: 'controlled', name: '成果受控验收', inputModalities: ['text' as const, 'image' as const] }] }
    async resolveModel(provider: string, id: string) { return { provider, id, name: '成果受控验收', inputModalities: ['text' as const, 'image' as const], context: { contextWindow: 128000 }, defaultMaxTokens: 2048 } }
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      let name = '', args: any = {}, text = '成果受控验收'
      if (options.purpose !== 'session-title') {
        const start = options.messages.findLastIndex(m => m.role === 'user' && m.source?.kind === 'user')
        const input = start < 0 ? '' : JSON.stringify(options.messages[start].content)
        const format = /交付回放\s+(CSV|JSON|Excel|HTML|SVG)/i.exec(input)?.[1].toLowerCase()
        const mixed = input.includes('HTML 图文')
        const plain = input.includes('HTML 文字')
        const results = options.messages.slice(start + 1).filter(m => m.role === 'tool')
        const previous = () => JSON.parse(results.at(-1)!.content.filter(b => b.type === 'text').map(b => b.text).join(''))
        const native = nativeFixture(input, results)
        if (native?.name) {
          const root = workspaces ? process.env.DSH_HOME : process.env.HUOHUO_NATIVE_FIXTURE
          await checkFixtureWorkspace(root ?? '', options.sessionId, workspaces)
        }
        if (native) ({ name, args, text } = native)
        else if (!format) text = '受控验收：仅接受“交付回放 CSV / JSON / Excel / HTML / SVG”，未连接真实模型。'
        else if (results.length === 0) { name = 'skill'; args = { name: 'huohuo-deliverables' } }
        else if (format === 'svg' && results.length === 1) {
          name = 'create_research_file'; args = chain
        } else if (format === 'svg') {
          assert.equal(previous().ok, true, JSON.stringify(previous()))
          assert.equal(previous().file.format, 'svg')
          text = '已生成 SVG 产业链图谱（合成样本） `' + previous().file.filename + '`，可在卡片中预览或下载。'
        }
        else if ((plain && results.length === 2) || (mixed && results.length === 3)) {
          const result = previous()
          assert.equal(result.ok, true, JSON.stringify(result))
          assert.equal(result.file.content_kind, 'report')
          text = '已生成 HTML ' + (mixed ? '图文' : '文字') + '报告（合成样本）。下载后可离线查看。'
        } else if (plain && results.length === 1) {
          name = 'create_research_file'; args = textReport
        } else if (mixed && results.length === 1) {
          name = 'market_overview_lookup'
        } else if (mixed && results.length === 2) {
          assert.equal(previous().status, 'ok')
          name = 'create_research_file'; args = mixedReport(previous().evidence_id)
        } else if (format === 'html' && results.length === 1) {
          name = 'resolve_research_scope'; args = { query: '沪深300' }
        } else if (format === 'html' && results.length === 2) {
          const snapshot = previous().data
          name = 'confirm_research_entities'; args = { snapshot_id: snapshot.snapshot_id, version: snapshot.version }
        } else if (format === 'html' && results.length === 3) {
          const receipt = previous().confirmations?.[0]
          if (!receipt) text = '未确认指数，本轮没有生成报告。'
          else {
            name = 'index_performance_lookup'
            args = { confirmation_id: receipt.confirmation_id, start_date: '2026-07-01', end_date: '2026-09-30' }
          }
        } else if (format === 'html' && results.length === 4) {
          const source = previous()
          assert.equal(source.status, 'ok')
          name = 'create_research_file'
          args = { format, title: '沪深300三季度走势（合成样本）', content_kind: 'evidence',
            evidence_ids: [source.evidence_id], limitations: '样本仅用于交付验收，缺失数据未补零。' }
        } else if (results.length === 1) { name = 'market_overview_lookup' }
        else if (results.length === 2) {
          const source = previous()
          assert.equal(source.status, 'ok')
          name = 'create_research_file'
          args = { format: format === 'excel' ? 'xlsx' : format, title: '银行研究成果', content_kind: 'evidence', evidence_ids: [source.evidence_id], limitations: '明确合成验收资料，非真实投资研究。' }
          args.tables = [{ name: '对比数据', evidence_id: source.evidence_id, records_path: ['data', 'records'], columns: [
            { key: 'code', label: '证券代码', type: 'text' }, { key: 'name', label: '证券名称', type: 'text' },
            { key: 'price', label: '价格', type: 'number', unit: '元' }, { key: 'cost', label: '成本', type: 'number', unit: '元' },
            { key: 'rate', label: '变动比例', type: 'percent' }, { key: 'date', label: '资料日期', type: 'date' }, { key: 'note', label: '备注', type: 'text' },
          ] }]
          const row = source.data?.records?.[0]
          if (args.tables && row && !Object.hasOwn(row, 'code'))
            args.tables[0].columns = Object.entries(row).map(([key, value]) => ({
              key, label: key, type: typeof value === 'number' ? 'number' : 'text',
            }))
        } else if (process.env.HUOHUO_LIFECYCLE && input.includes('省略公告来源')) {
          const receipt = previous()
          assert.equal(receipt.ok, false)
          assert.equal(receipt.http_status, 400)
          assert.match(receipt.detail, /范围|来源|交付依据|使用权限/)
          text = '公告用途受限，未生成文件。'
        } else {
          assert.equal(previous().ok, true, JSON.stringify(previous()))
          assert.equal('file_path' in (previous().file ?? {}), false)
          const quirk = input.includes('回查展示回归')
            ? '\n\n<file_cards> </file_cards>\n\n![银行研究成果](/workspace/.huohuo-deliverables/银行研究成果-deadbeef.xlsx)\n\n'
            : ''
          text = format === 'html'
            ? '已生成 HTML 合成研究成果及来源说明。文件中含三季度指数走势图和明细，下载后可离线打开。合成行情有一处缺失，图中已断开。'
            : `已生成 ${format.toUpperCase()} 合成研究成果及来源说明。${quirk}请使用文件卡片的下载按钮保存；未知成本保留未知。这是受控数据与模型验收。`
          if (!quirk && format !== 'html')
            text += '\n\n文件 `' + previous().file.filename + '` 和 `交付说明.json`。'
        }
      }
      if (name) {
        const id = ToolCallId(`deliverable-${crypto.randomUUID()}`), argumentText = JSON.stringify(args)
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentText }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentText } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
  }
  return new Fixture()
}
