import { executionListQuery, researchStatuses } from '../research-query.js'
import { connectedTool, type ResolveChatConnection } from './connection.js'
import { citationLinks } from '../source-evidence.js'
import { optionalProductOrigin } from './public-url.js'
import { installMandateReferences } from './mandate-reference.js'
import { installSelectionReferences } from './selection-reference.js'
import { installStockResearch } from './stock-research.js'
import { createTransferTools, transferToolNames } from './transfer-tools.js'
import { createIndustryChainTools, industryChainToolNames } from './industry-chain-tools.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import * as skillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { fileURLToPath } from 'node:url'
import { chatInvariants } from './policy.js'
import '@deepseek-ai/dsh-system-prompt'
import { createHash } from 'node:crypto'

import { createEntityConfirmationTool, nativeEntityQuestion, entityToolName } from './entity-tools.js'
import { createResearchTools, researchToolNames } from '../tools/research-tools.js'
import { createStrategyTools, strategyToolNames, type StrategyQuestion } from './strategy-tools.js'
import { createInvestmentTools, investmentToolNames } from './investment-tools.js'
import { createNotificationTools, notificationToolNames } from './notification-tools.js'
import { createNavigationTools, navigationToolNames } from './navigation-tools.js'
import { createMarketTools, marketToolNames } from './market-tools.js'
import { createDataSourceTools, dataSourceToolNames } from './data-source-tools.js'
import { createMandateTools, mandateToolNames } from './mandate-tools.js'
import { createTTradeTools, tTradeToolNames } from './t-trade-tools.js'
import { createRiskTools, riskToolNames } from './risk-tools.js'
import {createPersonalizationTools,personalizationToolNames} from './personalization-tools.js'
import {createPositionRiskTools,positionRiskToolNames} from './position-risk-tools.js'
import {createResearchReviewTools,researchReviewToolNames} from './research-review-tools.js'
import { createDeliverableTools, deliverablePromptSection, deliverableToolNames } from './deliverable-tools.js'
import { deliveryRecorder } from './deliverable-events.js'

export const chatToolNames = ['submit_quote_research', 'list_research', 'get_research', 'research_events',
  'research_evidence', 'cancel_research', 'retry_research', ...mandateToolNames, ...tTradeToolNames, ...researchToolNames, ...researchReviewToolNames, ...investmentToolNames, ...riskToolNames, ...personalizationToolNames, ...positionRiskToolNames, ...notificationToolNames, ...navigationToolNames, ...strategyToolNames, ...marketToolNames, ...dataSourceToolNames, ...industryChainToolNames, ...transferToolNames, ...deliverableToolNames]
export const nativeChatToolNames = ['ask_user_question', 'skill', 'read', 'read_image', 'write', 'edit', 'present']
export const allowedChatToolNames = [...chatToolNames, ...nativeChatToolNames, entityToolName]
export const inject = ['tools', 'skills', 'systemPrompt', 'sessionProjections']
const idSchema = { type: 'string', description: 'API 返回的 execution_id' }
const revisionSchema = { type: 'integer', minimum: 1, description: '最近查询得到的 revision' }

function exact(value: unknown, keys: string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) throw new Error('参数缺失或包含未允许字段')
  return value as Record<string, any>
}

export function createChatTools(address: string, token: string, ask?: StrategyQuestion, created?: Parameters<typeof createDeliverableTools>[2], webOrigin?: Parameters<typeof createNavigationTools>[2]): ToolDefinition[] {
  const base = new URL(address)
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port || base.pathname !== '/'
    || base.username || base.password || base.search || base.hash || !token) throw new Error('聊天 API 配置无效')
  const specs: [string, string, Record<string, unknown>][] = [
    [chatToolNames[0], '按用户明确要求提交一项沪深 A 股单次报价研究。仅返回已接受回执；不是完成。需明确六位证券代码。',
      { code: { type: 'string', pattern: '^[0-9]{6}$' }, question: { type: 'string', minLength: 1, maxLength: 4000 } }],
    [chatToolNames[1], '分页查询研究记录，每页最多 50 条。status 筛选全部历史；has_more 为 true 时以 next_cursor 作为 before 继续，不得把当前页当作全部历史。', { status: { type: 'string', enum: [...researchStatuses] }, before: { type: 'string', description: '上一页返回的 next_cursor；切换状态时省略' } }],
    [chatToolNames[2], '查询任务的真实状态、revision 和结果；不可从对话推断完成。', { execution_id: idSchema }],
    [chatToolNames[3], '查询任务事件，区分排队、领取、DSH 收件和结果入库。', { execution_id: idSchema }],
    [chatToolNames[4], '查询留存证据及时间、来源和 attempt；当前结果引用的 evidence_ids 才属于当前结果。', { execution_id: idSchema }],
    [chatToolNames[5], '用户明确要求后取消 queued/running 任务；先查询 revision。取消阻断迟到提交，不保证外部请求撤回。',
      { execution_id: idSchema, expected_revision: revisionSchema }],
    [chatToolNames[6], '仅在用户明确要求重试时，对 failed/interrupted 任务创建新尝试；先查询 revision，禁止自动重试。',
      { execution_id: idSchema, expected_revision: revisionSchema }],
  ]
  return [...specs.map<ToolDefinition>(([name, description, properties]) => ({
    name, description, parameters: { type: 'object', properties, required: name === 'list_research' ? [] : Object.keys(properties), additionalProperties: false },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      ...(name === 'research_evidence' && { presentationMeta: (_args, value) => (value as { citations?: [] }).citations ?? [] }),
    },
    timeoutMs: 20_000,
    async execute(input, exec) {
      const args = name === 'list_research' ? (executionListQuery(input), input as Record<string, any>) : exact(input, Object.keys(properties))
      const session = exec.agent?.session.id
      if (!session || !exec.callId) throw new Error('缺少可信会话与工具调用身份')
      const requestKey = 'chat:' + createHash('sha256').update(JSON.stringify([session, exec.callId, name])).digest('hex')
      let path = '/executions'; let body: unknown
      if (name === 'submit_quote_research') {
        if (typeof args.code !== 'string' || !/^\d{6}$/.test(args.code)) throw new Error('请提供六位沪深 A 股代码')
        const exchange = /^(600|601|603|605|688|689)/.test(args.code) ? 'SSE'
          : /^(000|001|002|003|300|301)/.test(args.code) ? 'SZSE' : null
        if (!exchange) throw new Error('当前只支持沪深 A 股代码，不支持指数或其他市场')
        if (typeof args.question !== 'string' || !args.question.trim() || args.question.length > 4000) throw new Error('问题须为 1–4000 字的文本')
        body = { request_key: requestKey, scope: { entity_id: `SEC:CN:A:${args.code}`, exchange, operation: 'quote_snapshot' }, question: args.question }
      } else if (name === 'list_research') {
        path += executionListQuery(args)
      } else {
        if (typeof args.execution_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(args.execution_id)) throw new Error('任务 ID 无效，请先查询任务列表')
        path += '/' + args.execution_id
        if (name === 'research_events') path += '/events'
        if (name === 'research_evidence') path += '/evidence'
        if (name === 'cancel_research' || name === 'retry_research') {
          if (!Number.isSafeInteger(args.expected_revision) || args.expected_revision < 1) throw new Error('请先查询任务的有效 revision')
          path += name === 'cancel_research' ? '/cancel' : '/retry'
          body = { request_key: requestKey, expected_revision: args.expected_revision }
        }
      }
      try {
        const response = await fetch(new URL(path, base), { method: body === undefined ? 'GET' : 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
            'X-Huohuo-Chat-Session': encodeURIComponent(session) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(15_000)]), redirect: 'error' })
        const result = await response.json() as any
        if (!response.ok) return { ok: false, http_status: response.status, error: result.error, detail: result.detail,
          guidance: '冲突或失败不等于成功。查询最新状态；不得自动重新提交或重试研究。' }
        const citations = name === 'research_evidence' && Array.isArray(result)
          ? result.flatMap(row => citationLinks(row, { execution: args.execution_id }, optionalProductOrigin(webOrigin))).slice(0, 81)
          : undefined
        return { ok: true, data: result, ...(citations ? { citations } : {}), ...(body ? { request_key: requestKey } : {}) }
      } catch {
        return { ok: false, error: body ? 'submission_unknown' : 'backend_unavailable', request_key: requestKey,
          guidance: '后台连接中断。写操作可能已被接受；先查询最近任务核对，不要创建另一项重复研究。' }
      }
    },
  })), ...createMandateTools(address, token, ask, webOrigin), ...createTTradeTools(address, token, ask), ...createResearchTools(address, token, webOrigin), ...createResearchReviewTools(address, token), ...createInvestmentTools(address, token, ask), ...createRiskTools(address, token, ask), ...createPersonalizationTools(address, token, ask), ...createPositionRiskTools(address, token), ...createNotificationTools(address, token, ask), ...createNavigationTools(address, token, webOrigin), ...createStrategyTools(address, token, ask), ...createMarketTools(address, token, webOrigin), ...createDataSourceTools(address, token, ask), ...createIndustryChainTools(address, token, ask), ...createTransferTools(address, token, ask), ...createDeliverableTools(address, token, created)]
    .sort((a, b) => chatToolNames.indexOf(a.name) - chatToolNames.indexOf(b.name))
}

export async function installChatCapabilities(
  ctx: Context,
  resolve: ResolveChatConnection,
  skillDirectory = fileURLToPath(new URL('../../../product/skills/chat/', import.meta.url)),
  options: {
    exclude?: readonly string[]
    present?: (result: unknown, connection: import('./connection.js').ChatConnection) => unknown
  } = {},
): Promise<void> {
  installMandateReferences(ctx, resolve)
  installSelectionReferences(ctx)
  if (!['resolve_research_scope', entityToolName, 'ask_user_question'].some(name => options.exclude?.includes(name))) {
    installStockResearch(ctx)
  }
  const ask = nativeEntityQuestion(ctx),
    recorder = deliveryRecorder(ctx)
  // Templates only supply existing schemas; the dummy target is never called.
  const templateConnection = { api: 'http://127.0.0.1:1', token: 'not-connected' }
  const create = (connection: import('./connection.js').ChatConnection) => [
    ...createChatTools(connection.api, connection.token, ask, recorder, connection.webOrigin ?? ''),
    createEntityConfirmationTool(connection.api, connection.token, ask),
  ]
  // Tool factories own confirmation and uncertain-submission replay state. Reuse them
  // for a connection within this Agent scope, while still resolving credentials per call.
  const connections = new Map<string, ToolDefinition[]>()
  const toolsFor = (connection: import('./connection.js').ChatConnection) => {
    const key = createHash('sha256')
      .update(JSON.stringify([connection.api, connection.token, connection.webOrigin ?? '']))
      .digest('hex')
    let tools = connections.get(key)
    if (!tools) {
      tools = create(connection)
      connections.set(key, tools)
    }
    return tools
  }
  for (const template of create(templateConnection).filter(
    (tool) => !options.exclude?.includes(tool.name),
  ))
    ctx.tools.register(
      connectedTool(
        template,
        resolve,
        (connection) => {
          const tool = toolsFor(connection).find((tool) => tool.name === template.name)!
          if (tool.name === 'open_product_view' && !connection.webOrigin)
            return {
              ...tool,
              async execute() {
                return {
                  ok: true,
                  navigation_required: true,
                  guidance:
                    '请在 DSH 设置 → 火火连接中点击“打开完整火火”。非受管实例请使用原启动命令；本次未修改业务数据。',
                }
              },
            }
          return tool
        },
        options.present,
      ),
    )
  ctx.plugin(skillFilesystem, {
    providerName: 'huohuo-bundled',
    includeDefaultRoots: false,
    bundledSkillDir: skillDirectory,
    watch: false,
  })
  ctx.systemPrompt.section({
    name: 'huohuo:invariants',
    order: 100,
    text: chatInvariants,
    interpolate: false,
  })
  ctx.systemPrompt.section({
    name: 'ui:deliverable-file-references',
    order: ctx.systemPrompt.getSectionOrder?.('DELIVERABLE_FILE_REFERENCES') ?? 9000,
    text: deliverablePromptSection,
    interpolate: false,
  })
}
export async function apply(ctx: Context): Promise<void> {
  // The complete product still refuses an invalid launch configuration immediately.
  createChatTools(process.env.HUOHUO_CHAT_API ?? '', process.env.HUOHUO_USER_TOKEN ?? '')
  await installChatCapabilities(ctx, async () => {
    const web = ctx.get('webApp' as any) as { getAdvertisedUrl(): string } | undefined
    return {
      api: process.env.HUOHUO_CHAT_API ?? '',
      token: process.env.HUOHUO_USER_TOKEN ?? '',
      webOrigin: web?.getAdvertisedUrl() ?? process.env.HUOHUO_CHAT_WEB_ORIGIN,
    }
  })
}
