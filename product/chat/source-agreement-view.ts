/** Expose decisions and evidence counts only. Never forward raw business rows or approval tokens. */
import { fallbacks, operations } from '../source-agreements.js'
import { revisionFields } from '../source-revisions.js'
const connection = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$',
}
const target = {
  type: 'string',
  minLength: 1,
  maxLength: 260,
  pattern: '^(mandate|strategy|request|execution|backtest)/[^\\s]+$',
}
const ref = {
  type: 'object',
  properties: {
    connection_id: connection,
    upstream: connection,
    revision: { type: 'integer', minimum: 0 },
  },
  additionalProperties: false,
  required: ['connection_id', 'upstream', 'revision'],
}
const bindings = {
  type: 'array',
  minItems: 1,
  maxItems: 32,
  items: {
    type: 'object',
    required: ['key', 'primary'],
    additionalProperties: false,
    properties: {
      key: { type: 'string', minLength: 1, maxLength: 180 },
      primary: ref,
      backup: ref,
      fallback_on: {
        type: 'array',
        uniqueItems: true,
        maxItems: Object.keys(fallbacks).length,
        items: { type: 'string', enum: Object.keys(fallbacks) },
      },
    },
  },
}
export const agreementQuery = {
  view: { type: 'string', enum: ['connections', 'agreements', 'impact', 'revision', 'result'] },
  provider_id: connection,
  symbol: { type: 'string', pattern: '^[0-9]{5,6}$' },
  trade_date: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
  field: { type: 'string', enum: Object.keys(revisionFields) },
  source_version: { type: 'string', pattern: '^(?:[a-f0-9]{16}|[a-f0-9]{64})$' },
  page: { type: 'integer', minimum: 1, maximum: 100000 },
  operation_id: { type: 'string', pattern: '^src_[a-f0-9]{32}$' },
  plan_digest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
}
export const agreementFields = {
  target,
  bindings,
  delete_definition: { type: 'boolean' },
  choices: {
    type: 'array',
    maxItems: 256,
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['target', 'action'],
      properties: {
        target,
        action: {
          type: 'string',
          enum: Object.keys(operations).filter((k) => k !== 'bind' && k !== 'grant_chat'),
        },
        bindings,
      },
    },
  },
}

const array = (x: any): any[] => (Array.isArray(x) ? x : [])
const strings = (x: any) => array(x).filter((v) => typeof v === 'string')
const pick = (x: any, keys: string) =>
  Object.fromEntries(
    keys
      .split(' ')
      .flatMap((k) => (['string', 'number', 'boolean'].includes(typeof x?.[k]) ? [[k, x[k]]] : [])),
  )
const route = (v: any) => pick(v, 'connection_id upstream revision name available preferred reason')
function need(n: any) {
  return {
    ...pick(n, 'key market capability asset_class adjustment required'),
    ...(n.primary ? { primary: route(n.primary) } : {}),
    ...(n.backup ? { backup: route(n.backup), fallback_on: strings(n.fallback_on) } : {}),
    ...(n.options ? { options: array(n.options).map(route) } : {}),
  }
}
function task(t: any) {
  return {
    ...pick(t, 'key name kind version state status agreement_version revision'),
    ...(t.issue ? { issue: pick(t.issue, 'status reason') } : {}),
    actions: strings(t.actions),
    detail: pick(t.detail, 'subject exchange mode daily_time shadow through lookback_days'),
    needs: array(t.needs).map(need),
  }
}
export const inventoryView = (data: any) => ({
  targets: array(data.targets).map(task),
  fallback_reasons: Object.keys(fallbacks),
})
export const impactView = (d: any) => ({
  ...pick(d, 'connection_id name revision enabled removable shared custom'),
  history: array(d.history).map((h) => pick(h, 'kind total')),
  routes: array(d.routes).map((r) => pick(r, 'market capability mode')),
  counts: pick(d.counts, 'shadow mandate position watch strategy once switch pause'),
  items: array(d.items).map((i) => ({
    ...task(i),
    allowed: strings(i.allowed),
    references: array(i.references).map((r) => pick(r, 'key role upstream required')),
    activity: pick(i.activity, 'jobs notifications collecting'),
    ...(i.alternative
      ? {
          alternative: {
            ...pick(i.alternative, 'action'),
            bindings: array(i.alternative.bindings).map(need),
          },
        }
      : {}),
    ...(i.cleanup
      ? {
          cleanup: pick(
            i.cleanup,
            'strategy_positions strategy_signals shadow_equity shadows evolution_previews strategy_backtests gene_archive events_ledger',
          ),
        }
      : {}),
  })),
})
export const receiptView = (r: any) => ({
  ...pick(
    r,
    'operation_id plan_digest status operation removed connection_id preferences credentials definition_kept',
  ),
  items: array(r.items).map((i) => ({
    ...pick(i, 'target name action agreement_version revalidation'),
    ...(i.deleted ? { snapshot_saved: true } : {}),
  })),
  ...(r.failed ? { failed: array(r.failed).map((i) => pick(i, 'target name reason')) } : {}),
  ...(r.skipped ? { skipped: array(r.skipped).map((i) => pick(i, 'target name reason')) } : {}),
})
