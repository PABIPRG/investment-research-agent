import { createHash } from 'node:crypto'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
export const strategyToolNames = [
  'read_strategy_records',
  'list_strategy_plugins',
  'manage_strategy',
]
export type StrategyQuestion = (questions: unknown[], exec: ToolRunContext) => Promise<any>
const text = { type: 'string', minLength: 1, maxLength: 1000 }
export function losslessJson(value: unknown): unknown {
  if (typeof value === 'number')
    return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null
  if (Array.isArray(value)) return value.map(losslessJson)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, losslessJson(item)]))
  return value
}
const ruleParams = {
  ma_cross: { fast: { type: 'number' }, slow: { type: 'number' } },
  momentum: { n: { type: 'number' } },
  breakout: { n: { type: 'number' } },
  rsi_reversal: {
    n: { type: 'number' },
    oversold: { type: 'number' },
    overbought: { type: 'number' },
  },
  bollinger: { n: { type: 'number' }, k: { type: 'number' } },
  volume_breakout: { n: { type: 'number' }, vol_mult: { type: 'number' } },
}
const assetPool = {
  type: 'object',
  properties: {
    top_n: { type: 'integer', minimum: 1, maximum: 10 },
    rebalance_days: { type: 'integer', minimum: 1, maximum: 60 },
    ranking_days: { type: 'integer', minimum: 2, maximum: 120 },
    weighting: { type: 'string', enum: ['equal'] },
  },
  required: ['top_n', 'rebalance_days', 'ranking_days', 'weighting'],
  additionalProperties: false,
}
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
  rule: {
    type: 'object',
    additionalProperties: true,
    description:
      '仅 kind=composable：版本化表达式规则，支持逻辑/比较/滚动统计/布林带/穿越、下一根开盘或当根收盘退出、显式费用及 timeframe=1d 的已完成日线叠加。',
  },
  // Tier 1 策略包创建：plugin 指向已启用包，params 交由 sidecar 按 params_schema 严格校验。
  plugin: {
    type: 'object',
    properties: { package_id: text, version: text },
    required: ['package_id'],
    additionalProperties: false,
  },
  params: { type: 'object', additionalProperties: true },
  securities: {
    type: 'array',
    minItems: 1,
    maxItems: 300,
    items: {
      type: 'object',
      properties: {
        code: { type: 'string', pattern: '^[0-9]{6}$' },
        name: text,
        security: {
          type: 'object',
          properties: { entity_id: text, instrument_key: text, identity_version: text },
          required: ['entity_id', 'instrument_key', 'identity_version'],
          additionalProperties: false,
        },
      },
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
    description: 'create按板块名由程序解析；与securities不能同时提交。',
  },
  asset_pool: assetPool,
  costs: {
    type: 'object',
    properties: {
      commission_bps: { type: 'number', minimum: 0, maximum: 100 },
      slippage_bps: { type: 'number', minimum: 0, maximum: 100 },
      sell_tax_bps: { type: 'number', minimum: 0, maximum: 100 },
    },
    required: ['commission_bps', 'slippage_bps', 'sell_tax_bps'],
    additionalProperties: false,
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
  paper_trade: { type: 'boolean' },
  signal_notifications: { type: 'boolean' },
  evolution_notifications: { type: 'boolean' },
  auto_apply_evolution: { type: 'boolean' },
  suggestion_id: text,
  enabled: { type: 'boolean' },
  daily_time: { type: 'string', pattern: '^(1[6-9]|2[0-3]):[0-5][0-9]$' },
  strategy_ids: { type: 'array', maxItems: 100, items: text },
  actions: {
    type: 'array',
    minItems: 1,
    maxItems: 20,
    items: { type: 'string', enum: ['backtest', 'shadow', 'evolve'] },
  },
  retest_days: { type: 'integer', minimum: 1, maximum: 365 },
  lookback_days: { type: 'integer', minimum: 40, maximum: 1095 },
  event_candidates: { type: 'boolean' },
  archive_recall: { type: 'boolean' },
}
/** Chat carries reviewable facts; day-level paths remain in the authoritative UI/API result. */
export function strategyChatView(value: any): any {
  if (Array.isArray(value)) return value.map(strategyChatView)
  if (!value || typeof value !== 'object') return value
  if (value.gross && value.net) {
    const summary = (r: any) =>
      r
        ? Object.fromEntries(
            ['n_evaluated', 'win_rate_pct', 'avg_simulated_return_pct', 'portfolio']
              .filter((k) => k in r)
              .map((k) => [k, r[k]]),
          )
        : r
    const parts = (v: any) =>
      Object.fromEntries(
        ['in', 'out'].map((k) => [k, { summary: summary(v[k].summary), fees: v[k].fees }]),
      )
    return {
      ...Object.fromEntries(
        [
          'definition_version',
          'rule_semantics_version',
          'engine_version',
          'cost_model_version',
          'data_contract_version',
          'rule_semantics',
          'reason',
          'verification_status',
          'thresholds_pass',
          'costs',
          'cost_note',
          'data_mode',
          'price_note',
          'sample_split',
          'benchmark',
          'initial_capital',
        ]
          .filter((k) => k in value)
          .map((k) => [k, value[k]]),
      ),
      in_sample: summary(value.in_sample),
      out_of_sample: summary(value.out_of_sample),
      gross: parts(value.gross),
      net: parts(value.net),
      buy_and_hold: {
        gross: parts(value.buy_and_hold.gross),
        net: parts(value.buy_and_hold.net),
        method: value.buy_and_hold.method,
      },
      cost_sensitivity: value.cost_sensitivity,
      sources: value.sources?.map((s: any) =>
        Object.fromEntries(
          [
            'instrument_key',
            'source',
            'source_symbol',
            'price_type',
            'adjustment',
            'volume_unit',
            'volume_note',
            'fetched_at',
            'actual_window',
            'bars',
            'sha256',
            'gaps',
            'data_mode',
            'snapshot_note',
          ]
            .filter((k) => k in s)
            .map((k) => [k, s[k]]),
        ),
      ),
      detail_note: '逐日曲线与逐笔成交保存在本实例完整结果；聊天返回聚合与来源，可在策略详情核对。',
    }
  }
  const result: any = {}
  for (const [key, item] of Object.entries(value)) {
    if (['equity_curve', 'curve', 'per_symbol', 'records'].includes(key)) continue
    result[key] = strategyChatView(item)
  }
  if (result.backtest && result.strategy?.backtest)
    result.strategy = {
      ...result.strategy,
      backtest: { reason: result.backtest.reason, engine_version: result.backtest.engine_version },
    }
  if (result.id && result.action && result.result?.backtest) {
    const r = result.result.backtest
    result.result = {
      backtest: Object.fromEntries(
        ['reason', 'engine_version', 'verification_status', 'data_mode', 'costs'].map((k) => [
          k,
          r[k],
        ]),
      ),
      full_result_ref: { run_id: result.id, note: '完整结果按strategy_id查询或打开策略详情' },
    }
  }
  if (result.backtest && result.run?.result?.backtest)
    result.run = { ...result.run, result: { full_result_ref: { run_id: result.run.id } } }
  return result
}
export function boundedStrategyChatView(value: any): any {
  const result = strategyChatView(value)
  if (Buffer.byteLength(JSON.stringify(result)) <= 18000) return result
  if (result.strategies)
    return {
      strategies: result.strategies
        .slice(0, 5)
        .map((s: any) => ({
          ...Object.fromEntries(
            ['id', 'name', 'revision', 'definition_version', 'status', 'verification_status'].map(
              (k) => [k, s[k]],
            ),
          ),
          evolve: s.evolve ? { state: s.evolve.state, tier: s.evolve.tier } : undefined,
          securities: s.securities?.map((x: any) => ({
            code: x.code,
            name: x.name,
            instrument_key: x.instrument_key,
            entity_id: x.entity_id,
            identity_version: x.identity_version,
          })),
        })),
      strategy_count: result.strategies.length,
      truncated: true,
      runs: result.runs
        ?.slice(0, 5)
        .map((r: any) =>
          Object.fromEntries(
            ['id', 'strategy_id', 'action', 'status', 'error'].map((k) => [k, r[k]]),
          ),
        ),
      ...(result.universe ? { universe: result.universe } : {}),
      ...(result.sector_constituents ? { sector_constituents: result.sector_constituents } : {}),
      guidance: '当前记录较多，先用strategy_id限定查询，再核对完整聚合与来源；完整明细在策略详情。',
    }
  return result
}
const strategyPayload = {
  type: 'object',
  properties: fields,
  additionalProperties: false,
  allOf: Object.entries(ruleParams).map(([kind, properties]) => ({
    if: { properties: { kind: { const: kind } }, required: ['kind'] },
    then: { properties: { params: { type: 'object', properties, additionalProperties: false } } },
  })),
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
        ? '查询当前实例策略的名称、规则、真实 revision、跟踪阶段、风险警示、验证结果、回测/影子记录和进化预案。evolve.state=watch 表示风险警示。查看 automation.simulation_members 中的 backtest、confirm、active 区分待重新回测、待确认起点和正在模拟。使用 universe_name 和可选的 universe_as_of 查询板块成分及可用时段。查进化记录时传 strategy_id 和 evolution_page（从 1 开始，每页 3 条），可选 changes_only 只看已经生效的变化，不能同时传 request_key。常规查询同时返回 automation 后台约定、suggestions 候选建议、background_jobs 与 planner_jobs。空记录不代表策略无效。'
        : name === 'list_strategy_plugins'
          ? '只读查询当前实例策略包目录：返回已启用策略包的 package_id、version、display_name、tier、trust_level、status、data_requirements、params_schema 与摘要；include_disabled=true 时同时返回已停用与已隔离的包。创建策略用 manage_strategy 的 plugin 字段；本地 .hhstrat.zip 导入与启停、卸载不在聊天范围。'
          : '按明确需求保存候选、回测、更新影子验证、生成/应用进化结果、配置通知闭环、停止或删除策略。程序先预览并等待原生用户确认；模型不能提供确认回答。create可用 kind=composable 提交多条件/滚动指标/布林带/穿越/费用及已完成日线叠加 rule，也可用显式 securities 或 universe:{name,可选as_of} 按板块名称由程序解析成员；其余字段为名称、规则参数、假设、方向，并可设置 paper_trade、signal_notifications、evolution_notifications 与 auto_apply_evolution（默认开启）；固定篮子最多3只证券，资产池配置 asset_pool 时可提供2–20只候选，按 top_n、rebalance_days、ranking_days 等权动态换股。可先用 list_strategy_plugins 查询已启用策略包，再通过 plugin: { package_id, version } 与对应 params 创建 Tier 1 声明式策略（不传 kind，仅固定篮子，参数由程序按 params_schema 严格校验）；本地 .hhstrat.zip 导入留在「验证与演进 → 策略包」安全表单。全池 evolve/apply 使用 scope=pool 和最新 state_version；其他操作需最新strategy_id/revision，backtest另需起止日期，apply另需当前preview_token，signal_policy另需四个布尔开关，delete会移除当前策略并保留恢复审计快照。新策略预先授权 auto_apply_evolution 后，程序会原子应用版本/时效核验通过的 promote、demote、retire、mutate 结果；历史策略缺字段时保持关闭。自进化待确认或已应用结果只在应用内通知，不发送外部渠道，也不占自适应软消息配额。策略成交与其他正式通知共用统一队列、优先级、重试与 unknown 规则，成交固定高优先级并绕过硬性自适应。schedule 使用查询返回的 automation revision 及完整计划字段，显式确认调整/停用；有 source_members 时，启用需要非空 strategy_ids、actions 必含 backtest，可另选 shadow，普通策略按约定回测后单独确认模拟起点。组合条件仅支持沪深 A 股，当前板块名单只可在快照日后确认正向跟踪，历史名单只能在有效期内回测。有 source_members 时不发起 evolve/apply。simulation_members 中 backtest 表示待重验、confirm 表示待确认、active 表示已有模拟。切换账户保留旧轨迹，不能把前后收益拼接。event_candidates 和 archive_recall 均为 false。通过 read_data_sources 和 manage_data_sources 单独确认成员来源。移出成员解除来源约定，关闭后台计划保留历史。accept_suggestion 使用 suggestion_id，确认后保存待验证候选。策略虚拟持仓不修改真实持仓，不执行交易；自动演进只改策略研究状态与候选，不触碰券商账户。 固定篮子另支持完整security身份的股票型ETF及v2费用；动态资产池保持A股legacy无费用口径，不接受ETF。固定v2首次默认5/0/0bps，手动省略costs及后台重测继承已保存费用；显式改费须预览确认，gross/net/同标的持有分列。历史前缀修订拒绝重写；ETF环境未知不召回、ETF事件来源未核验时拒绝。',
    parameters:
      name === 'read_strategy_records'
        ? {
            type: 'object',
            properties: {
              strategy_id: text,
              request_key: text,
              evolution_page: { type: 'integer', minimum: 1 },
              changes_only: { type: 'boolean' },
              universe_name: { type: 'string', minLength: 1, maxLength: 40 },
              universe_as_of: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            },
            required: [],
            additionalProperties: false,
          }
        : name === 'list_strategy_plugins'
          ? {
              type: 'object',
              properties: {
                include_disabled: {
                  type: 'boolean',
                  description: '同时返回已停用与已隔离的策略包',
                },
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
                    'delete',
                    'schedule',
                    'accept_suggestion',
                    'signal_policy',
                  ],
                },
                payload: strategyPayload,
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
      const allowed =
        name === 'list_strategy_plugins'
          ? ['include_disabled']
          : read
            ? [
                'strategy_id',
                'request_key',
                'evolution_page',
                'changes_only',
                'universe_name',
                'universe_as_of',
              ]
            : ['action', 'payload']
      if (Object.keys(input).some((k) => !allowed.includes(k))) throw Error('参数包含未允许字段')
      if (read && 'universe_as_of' in input && !('universe_name' in input))
        throw Error('板块日期查询须同时提供 universe_name')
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
        if (name === 'list_strategy_plugins') {
          const includeDisabled = input.include_disabled === true
          const r = await fetch(new URL('/strategies/plugins', base), {
            method: 'GET',
            redirect: 'error',
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.any([exec.signal, AbortSignal.timeout(15000)]),
          })
          const value = (await r.json()) as any
          if (!r.ok) throw Error(value?.detail || value?.error || '策略包目录读取失败，请重试')
          const plugins = (Array.isArray(value?.plugins) ? value.plugins : [])
            .filter((p: any) =>
              includeDisabled ? p.status !== 'uninstalled' : p.status === 'installed',
            )
            .map((p: any) => ({
              package_id: p.package_id,
              version: p.version,
              display_name: p.display_name,
              tier: p.tier,
              trust_level: p.trust_level,
              status: p.status,
              builtin: p.builtin === true,
              data_requirements: p.data_requirements ?? {},
              params_schema: p.params_schema ?? {},
              summary: p.summary ?? '',
            }))
          return losslessJson({
            plugins,
            plugin_count: plugins.length,
            ...(includeDisabled
              ? {}
              : {
                  note: '仅返回已启用策略包；include_disabled=true 可同时返回已停用与已隔离的包。',
                }),
          })
        }
        if (read) return losslessJson(boundedStrategyChatView(await request('query', { ...input, chat_session_id: session })))
        if (!ask) throw Error('原生确认未装配，未执行策略变更')
        const preview = await request('prepare', {
          session_id: session,
          ...(input.payload?.universe ? { chat_session_id: session } : {}),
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
        return losslessJson(
          strategyChatView(
            await request(
              'commit',
              { session_id: session, chat_session_id: session, preview_id: preview.preview_id, request_key: key },
              110000,
            ),
          ),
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
