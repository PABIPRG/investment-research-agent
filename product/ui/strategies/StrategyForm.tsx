import { Select } from '../shared/Select.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { draftNumber, type DraftNumber } from '../shared/draft-number.js'
import { useEffect, useId, useState } from 'react'
import type { Security } from '../investment/types.js'
import { defaults, paramLabels, ruleLabels } from './model.js'
import { buildComposableRule, initialComposition } from './composable-model.js'
import { ComposableFields } from './ComposableFields.js'
import { UniverseFields } from './UniverseFields.js'
import { StrategyPolicyFields } from './StrategyPolicyFields.js'
import { MultiSecurityPicker } from './MultiSecurityPicker.js'
import { PoolFields, type AssetPoolDraft } from './PoolFields.js'
import { SchemaParamsFields } from './SchemaParamsFields.js'
import {
  defaultParamsForSchema,
  fetchStrategyPlugins,
  validateParamsSchema,
  type ParamValue,
  type StrategyPluginView,
} from './plugin-model.js'
import form from '../Form.module.css'

const pluginOption = (plugin: StrategyPluginView) => `plugin:${plugin.package_id}@${plugin.version}`

export function StrategyForm({ submit, busy }: { submit: (payload: any) => void; busy: boolean }) {
  const [securities, setSecurities] = useState<Security[]>([]),
    [poolEnabled, setPoolEnabled] = useState(false),
    [universe, setUniverse] = useState({ board: false, name: '', asOf: '' }),
    [composable, setComposable] = useState(initialComposition),
    [pool, setPool] = useState<AssetPoolDraft>({
      top_n: 3,
      rebalance_days: 5,
      ranking_days: 20,
      weighting: 'equal',
    }),
    [ruleOption, setRuleOption] = useState('ma_cross'),
    [params, setParams] = useState<Record<string, DraftNumber>>(defaults.ma_cross),
    [plugins, setPlugins] = useState<StrategyPluginView[]>([]),
    [pluginParams, setPluginParams] = useState<Record<string, ParamValue>>({})
  // 策略包目录失败或加载中不阻断表单；平滑回退到既有 6 条内置规则。
  useEffect(() => {
    let alive = true
    void fetchStrategyPlugins()
      .then((list) => {
        if (alive) setPlugins(list)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const customPlugins = plugins.filter(
    (p) => !p.builtin && p.tier === 'tier1_declarative' && p.status === 'installed',
  )
  const chooseRule = (value: string) => {
    setRuleOption(value)
    if (value === 'composable') {
      setPoolEnabled(false)
      setParams({})
      return
    }
    const plugin = customPlugins.find((item) => pluginOption(item) === value)
    if (plugin) setPluginParams(defaultParamsForSchema(plugin.params_schema))
    else setParams(defaults[value] ?? {})
  }
  // 已选策略包被停用或卸载后回到内置规则，避免提交失效引用。
  useEffect(() => {
    if (
      ruleOption.startsWith('plugin:') &&
      !customPlugins.some((plugin) => pluginOption(plugin) === ruleOption)
    )
      chooseRule('ma_cross')
  }, [plugins])
  const selectedPlugin = poolEnabled
    ? undefined
    : customPlugins.find((plugin) => pluginOption(plugin) === ruleOption)
  const pluginErrors = selectedPlugin
    ? validateParamsSchema(selectedPlugin.params_schema, pluginParams)
    : []
  const composed = ruleOption === 'composable'
  const useUniverse = composed && universe.board
  const maximum = composed ? 300 : poolEnabled ? 20 : 3
  const hintId = useId()
  const unsupported =
    !useUniverse &&
    (poolEnabled || composed) &&
    securities.some((s) => s.kind && s.kind !== 'stock')
  const previewHint = () => {
    if (unsupported) return '请移除非沪深 A 股的证券。'
    if (!useUniverse && securities.length > maximum)
      return `当前规则最多选择 ${maximum} 只证券，请先移除多余的证券。`
    if (poolEnabled && securities.length < 2) return '动态资产池至少需要 2 只股票。'
    if (poolEnabled && pool.top_n !== '' && pool.top_n > securities.length)
      return `已选 ${securities.length} 只股票，请补足到 ${pool.top_n} 只或调低最多持仓数。`
    if (useUniverse && !universe.name.trim()) return '请填写板块或主题名称。'
    if (!securities.length && !useUniverse) return '请先选择证券。'
    if (
      composed &&
      !composable.targetEnabled &&
      !composable.floorEnabled &&
      !composable.timeEnabled
    )
      return '至少选择一个退出条件。'
    if (pluginErrors.length) return '请检查策略包参数。'
  }
  const hint = previewHint()
  const picker = (
    <MultiSecurityPicker
      value={securities}
      onChange={setSecurities}
      maximum={maximum}
      scope={composed ? '组合条件' : poolEnabled ? '动态资产池' : '固定篮子'}
      disabled={busy}
    />
  )
  return (
    <form
      className={form.form}
      onSubmit={(e) => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        if (!hint) {
          const structured = composed ? buildComposableRule(composable) : undefined
          submit({
            name: data.get('name'),
            ...(selectedPlugin
              ? {
                  plugin: {
                    package_id: selectedPlugin.package_id,
                    version: selectedPlugin.version,
                  },
                  params: pluginParams,
                }
              : composed
                ? { kind: 'composable', params: structured!.params, rule: structured!.rule }
                : { kind: ruleOption, params }),
            ...(useUniverse
              ? {
                  universe: {
                    name: universe.name.trim(),
                    ...(universe.asOf ? { as_of: universe.asOf } : {}),
                  },
                }
              : {
                  securities: securities.map(
                    ({ code, name, entity_id, instrument_key, identity_version }) => ({
                      code,
                      name,
                      ...(instrument_key && entity_id && identity_version
                        ? { security: { entity_id, instrument_key, identity_version } }
                        : {}),
                    }),
                  ),
                }),
            ...(poolEnabled && !composed ? { asset_pool: pool } : {}),
            rationale: data.get('rationale'),
            direction: data.get('direction'),
            paper_trade: data.get('paper_trade') === 'on',
            signal_notifications: data.get('signal_notifications') === 'on',
            evolution_notifications: data.get('evolution_notifications') === 'on',
            auto_apply_evolution: data.get('auto_apply_evolution') === 'on',
          })
        }
      }}
    >
      <FieldGroup title="研究对象">
        <label>
          策略名称
          <input
            name="name"
            required
            maxLength={100}
            placeholder="例如：贵州茅台均线观察"
            disabled={busy}
          />
        </label>
        <div className={form.grid}>
          <label>
            验证规则
            <Select value={ruleOption} disabled={busy} onChange={(e) => chooseRule(e.target.value)}>
              {Object.entries(ruleLabels).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              {!poolEnabled &&
                customPlugins.map((plugin) => (
                  <option key={pluginOption(plugin)} value={pluginOption(plugin)}>
                    [策略包] {plugin.display_name} v{plugin.version}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            研究方向
            <Select name="direction" disabled={busy}>
              <option>利好</option>
              <option>利空</option>
              <option>其他</option>
            </Select>
          </label>
        </div>
      </FieldGroup>
      <FieldGroup title={composed ? '选择股票或板块' : '验证范围'}>
        {!composed && (
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={poolEnabled}
              disabled={busy}
              onChange={(event) => {
                const enabled = event.target.checked
                setPoolEnabled(enabled)
                // Tier 1 策略包当前仅支持固定篮子；启用资产池时回到内置规则。
                if (enabled && ruleOption.startsWith('plugin:')) chooseRule('ma_cross')
              }}
            />
            启用动态资产池，按动量排名定期换股
          </label>
        )}
        {composed ? (
          <UniverseFields value={universe} onChange={setUniverse} busy={busy}>
            {picker}
          </UniverseFields>
        ) : (
          picker
        )}
        {poolEnabled && <PoolFields pool={pool} setPool={setPool} busy={busy} />}
      </FieldGroup>
      {composed ? (
        <ComposableFields value={composable} onChange={setComposable} busy={busy} />
      ) : (
        <FieldGroup title="规则参数">
          {selectedPlugin ? (
            <>
              {selectedPlugin.summary && <p className={form.hint}>{selectedPlugin.summary}</p>}
              <SchemaParamsFields
                schema={selectedPlugin.params_schema}
                values={pluginParams}
                onChange={setPluginParams}
                disabled={busy}
              />
              {pluginErrors.length > 0 && (
                <p role="alert" className={form.error}>
                  {pluginErrors[0]}
                </p>
              )}
            </>
          ) : (
            <div className={form.grid}>
              {Object.keys(params).map((key) => (
                <label key={key}>
                  {paramLabels[key]}
                  <input
                    type="number"
                    step="any"
                    required
                    value={params[key]}
                    disabled={busy}
                    onChange={(e) => setParams({ ...params, [key]: draftNumber(e.currentTarget) })}
                  />
                </label>
              ))}
            </div>
          )}
        </FieldGroup>
      )}
      <FieldGroup title="研究与跟踪">
        <label>
          研究假设
          <textarea
            name="rationale"
            required
            maxLength={1000}
            disabled={busy}
            placeholder="希望用什么规则验证什么判断？"
          />
        </label>
        {useUniverse && universe.asOf ? (
          <p className={form.hint}>这份历史名单只用于回测，不会开启模拟跟踪或买卖提醒。</p>
        ) : (
          <StrategyPolicyFields busy={busy} simulationOnly={composed} />
        )}
      </FieldGroup>
      {hint && (
        <p className={form.hint} id={hintId} role="status">
          {hint}
        </p>
      )}
      <div className={form.actions} data-sticky-actions>
        <button data-variant="primary" disabled={busy || !!hint} type="submit">
          {busy ? '正在准备预览…' : '预览策略'}
        </button>
      </div>
    </form>
  )
}
