import { createHash } from 'node:crypto'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
export const strategyToolNames = ['read_strategy_records', 'manage_strategy']
export type StrategyQuestion = (questions: unknown[], exec: ToolRunContext) => Promise<any>
const text = { type: 'string', minLength: 1, maxLength: 1000 }
const fields = {
  name: text,
  kind: {
    type: 'string',
    enum: [
      'ma_cross',
      'momentum',
      'rsi_reversal',
      'breakout',
      'bollinger',
      'volume_breakout',
      'composable',
    ],
  },
  params: {
    type: 'object',
    properties: Object.fromEntries(
      ['fast', 'slow', 'n', 'oversold', 'overbought', 'k', 'vol_mult'].map((x) => [
        x,
        { type: 'number' },
      ]),
    ),
    additionalProperties: { type: 'number' },
  },
  rule: {
    type: 'object',
    additionalProperties: true,
    description:
      '仅 kind=composable 使用。按策略 Skill 的可组合规则中间表示提交：version=1、timeframe、parameters、signal、exits、execution；由侧车严格验证，模型不得提交收益或验证结论。',
  },
  securities: {
    type: 'array',
    minItems: 1,
    maxItems: 300,
    items: {
      type: 'object',
      properties: { code: { type: 'string', pattern: '^[0-9]{6}$' }, name: text },
      required: ['code', 'name'],
      additionalProperties: false,
    },
  },
  universe: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 40 },
      as_of: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    },
    required: ['name'],
    additionalProperties: false,
    description:
      'create 可直接按板块名称建立：程序解析官方历史指数或当前主题完整名单并绑定证据；与 securities 不能同时提交。',
  },
  source_evidence_ids: { type: 'array', maxItems: 5, items: text },
  rationale: text,
  direction: { type: 'string', enum: ['利好', '利空', '其他'] },
  strategy_id: text,
  scope: { type: 'string', enum: ['pool'] },
  state_version: text,
  revision: { type: 'integer', minimum: 0 },
  start_date: text,
  end_date: text,
  preview_token: text,
  suggestion_id: text,
  enabled: { type: 'boolean' },
  daily_time: { type: 'string', pattern: '^(1[6-9]|2[0-3]):[0-5][0-9]$' },
  strategy_ids: { type: 'array', maxItems: 100, items: text },
  actions: {
    type: 'array',
    minItems: 1,
    maxItems: 3,
    items: { type: 'string', enum: ['backtest', 'shadow', 'evolve'] },
  },
  retest_days: { type: 'integer', minimum: 1, maximum: 365 },
  lookback_days: { type: 'integer', minimum: 40, maximum: 1095 },
  event_candidates: { type: 'boolean' },
  archive_recall: { type: 'boolean' },
}
export function strategyConfirmed(answer: any): boolean {
  return (
    Array.isArray(answer?.answers) &&
    answer.answers.length === 1 &&
    answer.answers[0].id === 'strategy-confirm' &&
    !answer.answers[0].custom &&
    Array.isArray(answer.answers[0].selected) &&
    answer.answers[0].selected.length === 1 &&
    answer.answers[0].selected[0] === '确认执行'
  )
}
export function createStrategyTools(
  address: string,
  token: string,
  ask?: StrategyQuestion,
): ToolDefinition[] {
  const base = new URL(address)
  if (
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    !base.port ||
    base.pathname !== '/' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !token
  )
    throw Error('策略 API 配置无效')
  return strategyToolNames.map((name) => ({
    name,
    description:
      name === 'read_strategy_records'
        ? '查询当前实例策略的名称、规则、真实 revision、验证状态、回测/影子记录和进化预案。另可传 universe_name（如“光伏板块”“CPO板块”“航天板块”），可选 universe_as_of=YYYY-MM-DD：程序按名称解析官方历史指数或当前主题完整名单。只有回执 historical_backtest=true 才能做该历史日的成分回测；current_snapshot 只能从当前/之后开始影子跟踪，不得用当前 CPO 等名单回填过去。空记录不代表策略无效。'
        : '按明确需求保存候选、回测、更新影子验证、生成/应用进化预案或停止策略。程序先预览并等待原生用户确认；模型不能提供确认回答。create需名称、规则、假设、方向，并二选一：securities 显式证券，或 universe:{name,可选as_of} 直接按“光伏板块/CPO板块/航天板块”等名称由程序解析。固定模板用 kind+params，任意可组合规则用 kind=composable+rule+params。程序解析结果会写明来源、时点、成员数及可回测区间；模型不得自行补成员或把当前快照回填历史。收益比较使用小数（3%=0.03）。全池 evolve/apply 使用 scope=pool 和最新 state_version；其他操作需最新strategy_id/revision，backtest另需起止日期，apply另需当前preview_token。仅做多研究模拟，不执行交易。',
    parameters:
      name === 'read_strategy_records'
        ? {
            type: 'object',
            properties: {
              strategy_id: text,
              request_key: text,
              universe_name: { type: 'string', minLength: 1, maxLength: 40 },
              universe_as_of: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
              sector_index_code: { type: 'string', enum: ['970035'] },
              sector_as_of: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            },
            required: [],
            additionalProperties: false,
          }
        : {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'create',
                  'backtest',
                  'shadow',
                  'evolve',
                  'apply',
                  'retire',
                  'schedule',
                  'accept_suggestion',
                ],
              },
              payload: { type: 'object', properties: fields, additionalProperties: false },
            },
            required: ['action', 'payload'],
            additionalProperties: false,
          },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_a: any, v: any) => [{ type: 'text', text: JSON.stringify(v) }],
    },
    timeoutMs: 2147483000,
    async execute(input: any, exec: ToolRunContext) {
      const session = exec.agent?.session.id
      if (!session || !exec.callId || !input || typeof input !== 'object' || Array.isArray(input))
        throw Error('缺少可信会话或参数无效')
      const read = name === 'read_strategy_records'
      if (
        Object.keys(input).some(
          (k) =>
            !(
              read
                ? [
                    'strategy_id',
                    'request_key',
                    'universe_name',
                    'universe_as_of',
                    'sector_index_code',
                    'sector_as_of',
                  ]
                : ['action', 'payload']
            ).includes(k),
        )
      )
        throw Error('参数包含未允许字段')
      if (read && 'sector_index_code' in input !== 'sector_as_of' in input)
        throw Error('历史成分查询须同时提供指数代码和日期')
      if (read && 'universe_as_of' in input && !('universe_name' in input))
        throw Error('板块日期查询须同时提供 universe_name')
      if (
        read &&
        'universe_name' in input &&
        ('sector_index_code' in input || 'sector_as_of' in input)
      )
        throw Error('两种板块查询参数不能混用')
      const key =
        'strategy:' +
        createHash('sha256')
          .update(JSON.stringify([session, exec.callId]))
          .digest('hex')
      async function request(path: string, body: any, timeout = 15000) {
        const r = await fetch(new URL('/strategies/' + path, base), {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.any([exec.signal, AbortSignal.timeout(timeout)]),
        })
        const value = (await r.json()) as any
        if (!r.ok) throw Error(value.detail || '策略请求未完成，请查询最新记录')
        return value
      }
      try {
        if (read) return await request('query', input)
        if (!ask) throw Error('原生确认未装配，未执行策略变更')
        const preview = await request('prepare', {
          session_id: session,
          request_key: key,
          ...input,
        })
        const answer = await ask(
          [
            {
              id: 'strategy-confirm',
              header: '确认策略操作',
              question: preview.summary,
              options: [
                { label: '确认执行', description: '按此预览执行；不进行真实交易。' },
                { label: '暂不执行', description: '保留讨论，不修改策略或发起计算。' },
              ],
            },
          ],
          exec,
        )
        if (!strategyConfirmed(answer) || exec.signal.aborted)
          return { status: 'cancelled', guidance: '用户未确认，未提交策略操作。' }
        return await request(
          'commit',
          { session_id: session, preview_id: preview.preview_id, request_key: key },
          110000,
        )
      } catch (e) {
        if (read)
          return {
            status: 'unavailable',
            error: e instanceof Error ? e.message : '策略记录暂时不可读',
          }
        return {
          status: 'unconfirmed',
          error: e instanceof Error ? e.message : '策略连接中断',
          request_key: key,
          guidance:
            '提交结果未知时先用 read_strategy_records 查询运行回执，不得自动更换请求标识重放。',
        }
      }
    },
  }))
}
