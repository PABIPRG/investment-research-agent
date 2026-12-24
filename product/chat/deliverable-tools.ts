/** 只生成受控成果，不允许模型指定本机路径或代码。 */
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { businessApi, businessTool } from './business-tools.js'

export const deliverableToolNames = ['create_research_file', 'read_research_file']
export interface ResearchFile {
  id: string; filename: string; file_path: string; metadata_path: string; bytes: number
  content_kind: string; download_url: string; metadata_url: string
}
const text = { type: 'string', minLength: 1, maxLength: 100 }
const analysisCell = { anyOf: [
  { type: 'string', maxLength: 16000 }, { type: 'null' },
  { type: 'object', additionalProperties: false, required: ['calculation', 'evidence_id'], properties: {
    calculation: { type: 'string', enum: ['covered_count'] },
    evidence_id: { type: 'string', minLength: 1, maxLength: 200 },
  } },
] }
const reportCell = { anyOf: [{ type: 'string', maxLength: 16000 }, { type: 'number' }, { type: 'null' }] }
const prose = { type: 'string', minLength: 1, maxLength: 16000 }
const origin = { type: 'string', enum: ['evidence', 'user_provided', 'model_analysis'] }
const evidenceId = { type: 'string', minLength: 1, maxLength: 200 }
const path = { type: 'array', maxItems: 8, items: text }
const tableName = { type: 'string', minLength: 1, maxLength: 31 }
const keys = { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true, items: text }
const nodeId = { ...text, maxLength: 48 }
const diagramFields = {
  layout: { type: 'string', enum: ['industry_chain', 'relationship', 'flowchart'] },
  source_text: prose,
  nodes: { type: 'array', minItems: 1, maxItems: 40, items: {
    type: 'object', additionalProperties: false, required: ['id', 'label'], properties: {
      id: nodeId, label: { ...text, maxLength: 80 }, detail: { ...text, maxLength: 180 },
      group: { ...text, maxLength: 28 }, shape: { type: 'string', enum: ['step', 'decision', 'terminal'] },
      evidence_id: evidenceId,
    },
  } },
  edges: { type: 'array', maxItems: 64, items: {
    type: 'object', additionalProperties: false, required: ['from', 'to'], properties: {
      from: nodeId, to: nodeId, label: { ...text, maxLength: 64 },
      inferred: { type: 'boolean' }, evidence_id: evidenceId,
    },
  } },
}
function tableSchema(report: boolean) {
  return {
    type: 'object', additionalProperties: false, required: report ? ['name', 'columns', 'origin'] : ['name', 'columns'], properties: {
      name: tableName, ...(report ? { origin, source_text: prose } : {}),
      evidence_id: evidenceId,
      records_path: path,
      columns: { type: 'array', minItems: 1, maxItems: 40, items: {
        type: 'object', additionalProperties: false, required: ['key', 'label', 'type'], properties: {
          key: text, label: text, type: { type: 'string', enum: ['text', 'number', 'percent', 'date'] },
          unit: { type: 'string', minLength: 1, maxLength: 50 },
        },
      } },
      rows: { type: 'array', maxItems: 5000, items: { type: 'object', additionalProperties: report ? reportCell : analysisCell } },
    },
  }
}
const reportBlocks = {
  type: 'array', minItems: 1, maxItems: 24, items: {
    type: 'object', additionalProperties: false, required: ['type'], properties: {
      type: { type: 'string', enum: ['paragraph', 'metrics', 'line', 'bar', 'table', 'diagram'] },
      ...diagramFields,
      title: text, origin, text: prose, evidence_id: evidenceId, field_path: path,
      table: tableName, columns: keys, row: { type: 'integer', minimum: 0, maximum: 4999 }, x: text, y: keys,
    },
  },
}
const fileCardGuidance = '文件卡片已由程序展示，用户可下载保存，HTML 报告和 SVG 图可在文件卡片预览或下载后离线打开。需要 HTML 或 SVG 正文链接时，把成功回执的完整 filename 作为行内代码，程序会匹配本轮文件，不编造路径或网址。正文说明内容、来源和限制，不贴源码或 file_cards 标签，不把成果写成 Markdown 图片。'
export const deliverablePromptSection = '用户要 HTML、SVG、图谱、流程图、关系图、图表或可下载研究报告时，加载 huohuo-deliverables。自定义版式、任意图形和其他格式可用原生 write、edit 和 present 交付，不能绕过来源授权或把受限资料转写到工作区。研究数据请用 create_research_file 核对权限。任何研究主题均可用静态 HTML，按需组合段落、指标、折线、柱图、图谱、表格或只给文字。独立 SVG 可用 diagram、line 或 bar。原始证据、用户原文和模型分析分开标注。仅用户明确要源码时才提供代码，不用代码代替成品。无法生成时说明原因，换格式先征得同意。导出或回查 CSV、JSON、Excel、HTML、SVG 时，仅成功的文件回执代表已交付，程序自动展示下载卡片。正文说明内容、来源、时点和限制。禁止使用 Markdown 图片语法（![...](...)）、禁止输出 <file_cards> 等占位标签、禁止把本机文件路径或下载接口写入正文。'

// 只核对本次明确引用的片段。附加上下文、工具结果和助手消息都不是用户原话。
function verifyUserQuotes(spec: {
  blocks?: { type?: string; origin?: string; text?: string; source_text?: string }[]
  tables?: { origin?: string; source_text?: string }[]
}, exec: ToolRunContext) {
  const quotes = [
    ...(spec.blocks ?? []).filter(b => b.origin === 'user_provided').map(b => b.type === 'diagram' ? b.source_text : b.text),
    ...(spec.tables ?? []).filter(t => t.origin === 'user_provided').map(t => t.source_text),
  ]
  if (!quotes.length) return
  const originals = (exec.agent?.session.deriveMessages?.() ?? [])
    .filter(m => m.role === 'user' && m.source.kind === 'user')
    .flatMap(m => m.content.filter(b => b.type === 'text').map(b => b.text))
  if (!quotes.every(q => q?.trim() && originals.some(t => t.includes(q)))) {
    throw Error('未在本对话的用户消息中匹配到完整原文。请逐字摘录，概括和推断请标为模型分析。')
  }
}

export function modelFacingDeliverable(file: ResearchFile) {
  const { file_path: _fp, metadata_path: _mp, download_url: _du, metadata_url: _mu, ...summary } = file
  return summary
}
export function createDeliverableTools(address: string, token: string, created?: (exec: ToolRunContext, file: ResearchFile) => void) {
  const api = businessApi(address, token)
  const properties = {
    format: { type: 'string', enum: ['csv', 'json', 'xlsx', 'html', 'svg'] },
    title: { type: 'string', minLength: 1, maxLength: 60 },
    content_kind: { type: 'string', enum: ['evidence', 'model_analysis', 'report'] },
    evidence_ids: { type: 'array', maxItems: 8, uniqueItems: true, items: evidenceId },
    limitations: { type: 'string', maxLength: 4000 },
    blocks: reportBlocks,
    tables: { type: 'array', maxItems: 6, items: { anyOf: [tableSchema(false), tableSchema(true)] } },
  }
  return [
    businessTool('create_research_file', '生成可下载的静态 HTML 报告、独立 SVG、CSV、JSON 或基础 Excel。先加载 huohuo-deliverables。任意主题报告用 format=html、content_kind=report，按 blocks 顺序编排。独立图用 format=svg、content_kind=report 和一个 diagram、line 或 bar 块。diagram 可嵌入 HTML，填 layout（industry_chain、relationship、flowchart）、origin（model_analysis 或 user_provided 附 source_text）、nodes 和 edges。节点 id、label，可选 group、detail、shape、evidence_id。连线 from 及 to 指向节点 id，可附 label、evidence_id，推断标 inferred=true。paragraph 写 origin 和 text，原始摘录用 evidence_id 和 field_path。metrics 用 table、row（从 0 开始）和 columns，line/bar 用 table、x 和 y 列名数组，table 引用同名表。每个报告表声明 origin。evidence 引用本会话允许导出明细的工具 evidence_ids，用 evidence_id、records_path 指向留存数据，不传 rows。user_provided 逐字引用用户原文，表用 source_text 和 rows。model_analysis 标明模型整理。仅指数走势图也可用 html + evidence 直接引用已确认的 index_performance_lookup 日线证据，省略 blocks 和 tables。CSV、JSON、Excel 必须填写 tables。获准的明细使用 evidence 模式，填写本次会话可核实的 evidence_ids、表格 evidence_id 和 records_path（data 下的 items、records 或 rows），不填写 rows。明细标题、表头、单位和说明由程序按证据生成。model_analysis 的 rows 只写文字结论或 null。需要覆盖数量时，在 number 列传 {"calculation":"covered_count","evidence_id":"实际编号"}，由程序读取。正文、标题和说明都不要手填数值或转录明细。主文件和说明分别核对来源、筛选条件、字段和在本轮读过的历史研究。代码列用 text，percent 用小数。CSV 支持单表并对前导零/公式文本增加单引号，无损选择 JSON/XLSX。最多六表、五万单元格、10 MiB。不接收源码、路径或公式，不发通知。',
      properties, ['format', 'title', 'content_kind', 'evidence_ids', 'limitations'], async (args, exec) => {
        if (args.content_kind === 'report') verifyUserQuotes(args, exec)
        let file: ResearchFile
        try { file = await api('/deliverables/create', exec, { session_id: exec.agent!.session.id, call_id: exec.callId, spec: args }) as ResearchFile }
        catch (error: any) {
          if (error.code !== 'submission_unknown' && !(error.http_status >= 500)) throw error
          return { ok: false, error: 'submission_unknown', source_call_id: exec.callId, guidance: '生成结果未知。使用 read_research_file 的 source_call_id 核对本次调用，不要重复生成。' }
        }
        created?.(exec, file)
        return { ok: true, file: modelFacingDeliverable(file), guidance: `已生成独立文件及交付说明；旧文件为生成时快照。${fileCardGuidance}` }
      }),
    businessTool('read_research_file', '核对本会话已生成成果及下载入口。重复生成结果未知时以原调用的成果编号核对；读取不重新研究、不更改文件。',
      { id: { type: 'string', pattern: '^[0-9a-f]{64}$' }, source_call_id: { type: 'string', minLength: 1, maxLength: 200 } }, [], async (args, exec) => {
        if (Boolean(args.id) === Boolean(args.source_call_id)) throw Error('提供成果编号或原生成调用编号之一')
        const file = await api('/deliverables/inspect', exec, { session_id: exec.agent!.session.id, ...args }) as ResearchFile
        created?.(exec, file)
        return { ok: true, file: modelFacingDeliverable(file), guidance: fileCardGuidance }
      }),
  ]
}
