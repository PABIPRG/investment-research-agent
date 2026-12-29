import { setTimeout as wait } from 'node:timers/promises'

// Only these descriptions and bounded metadata may cross the model job boundary.
const descriptions = {
  ok: '摘要通过初步检查',
  empty: '没有可用的正文或首页摘要',
  timeout: '请求超时',
  network: '网络请求失败',
  http: '接口拒绝请求或暂时不可用',
  model_unknown: '请核对模型名称',
  billing: '账户欠费，请核对余额',
  quota: '已达到使用上限',
  plan: '请核对套餐有效期和模型使用权限',
  rate_limit: '请求频率受限',
  busy: '模型服务繁忙',
  response_size: '接口响应超过长度限制',
  response_json: '接口响应不是有效的 JSON',
  missing_content: '接口没有返回文本内容',
  truncated: '模型输出被截断',
  filtered: '服务方拦截了本次内容',
  content_json: '文案不是有效的 JSON',
  range: '文案的源码提交或上一版与构建记录不一致',
  shape: '正文列表或摘要结构不符合要求',
  kind: '分类应为新增、改进或修复',
  length: '中文超过 120 字或英文超过 320 字符',
  text: '请检查双语文案是否为空、语言不符或包含特殊格式',
  claim: '含有指令或未经证实的承诺',
  refs: '缺少有效的 PR 引用或引用超出范围',
  duplicate_ref: '重复引用了同一条 PR',
  number_mismatch: '中英文数字不一致',
  number_source: '数字在引用的 PR 中没有依据',
  guide: '发布文案参考资料未通过检查',
  terminology: '固定术语的英文译法不符，请按术语表保留市场名称和复权方向',
  example: '照搬了往期范例，请根据本版 PR 重新表述',
}

// https://docs.bigmodel.cn/cn/api/api-code — 429 also covers permanent account errors.
const glmErrors = {
  1113: 'billing',
  1211: 'model_unknown',
  1302: 'rate_limit',
  1305: 'busy',
  1308: 'quota',
  1309: 'plan',
  1310: 'quota',
  1311: 'plan',
  1313: 'plan',
  1314: 'plan',
  1315: 'plan',
  1316: 'quota',
  1317: 'quota',
  1318: 'quota',
  1319: 'quota',
  1320: 'quota',
  1321: 'quota',
}

const endpoints = { 'glm-coding-plan': '智谱 Coding Plan 接口', 'glm-standard': '智谱标准接口' }

// The configured URL alone selects the destination. Recognize public routes for diagnostics,
// without copying a custom host/path into a log or sending a retry to another service.
function endpointKind(url) {
  if (url.host !== 'open.bigmodel.cn') return
  const match = /^\/api\/(coding\/)?paas\/v4(?:\/chat\/completions)?\/?$/.exec(url.pathname)
  if (match) return match[1] ? 'glm-coding-plan' : 'glm-standard'
}

function describeField(field) {
  if (!field) return ''
  if (field === 'headline') return '首页摘要'
  return '正文第 ' + (Number(field.match(/\d/)[0]) + 1) + ' 条'
}

export class DraftError extends Error {
  constructor(reason, field) {
    super([describeField(field), descriptions[reason]].filter(Boolean).join(' · '))
    this.reason = reason
    this.field = field
  }
}

// Job outputs are strings. Rebuild each record instead of copying arbitrary keys to the artifact.
export function readAttempts(raw) {
  try {
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows) || !rows.length || rows.length > 2) return null
    const attempts = []
    for (const { reason, field, httpStatus, providerCode, elapsedMs, endpoint } of rows) {
      if (
        typeof reason !== 'string' ||
        !Object.hasOwn(descriptions, reason) ||
        !Number.isSafeInteger(elapsedMs) ||
        elapsedMs < 0
      )
        return null
      const entry = { reason, elapsedMs }
      if (endpoint !== undefined) {
        if (typeof endpoint !== 'string' || !Object.hasOwn(endpoints, endpoint)) return null
        entry.endpoint = endpoint
      }
      if (field !== undefined) {
        if (typeof field !== 'string' || !/^(?:headline|items\[[0-7]\])$/.test(field)) return null
        entry.field = field
      }
      if (httpStatus !== undefined) {
        if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) return null
        entry.httpStatus = httpStatus
      }
      if (providerCode !== undefined) {
        if (!endpoint || typeof providerCode !== 'string' || glmErrors[providerCode] !== reason)
          return null
        entry.providerCode = providerCode
      }
      attempts.push(entry)
    }
    return attempts
  } catch {
    return null
  }
}

export function describeAttempt(
  { reason, field, httpStatus, providerCode, elapsedMs, endpoint },
  index,
) {
  const cause =
    httpStatus === 401
      ? '身份验证失败，请核对 API Key'
      : httpStatus === 403
        ? '没有接口访问权限'
        : httpStatus === 429 && reason === 'http'
          ? '请求受限，请核对频率和额度'
          : descriptions[reason]
  return [
    '第 ' + (index + 1) + ' 次（' + elapsedMs + ' 毫秒）',
    endpoints[endpoint],
    httpStatus && 'HTTP ' + httpStatus,
    providerCode && '智谱 ' + providerCode,
    describeField(field),
    cause,
  ]
    .filter(Boolean)
    .join(' · ')
}

function parseJSON(text, reason) {
  try {
    return JSON.parse(text)
  } catch {
    throw new DraftError(reason)
  }
}

async function responseDraft(response, validate) {
  const result = await response.text()
  if (result.length > 64_000) throw new DraftError('response_size')
  const choice = parseJSON(result, 'response_json')?.choices?.[0]
  if (choice?.finish_reason === 'length') throw new DraftError('truncated')
  if (['content_filter', 'sensitive'].includes(choice?.finish_reason))
    throw new DraftError('filtered')
  const content = choice?.message?.content
  if (typeof content !== 'string' || !content.trim()) throw new DraftError('missing_content')
  return validate(parseJSON(content, 'content_json'))
}

async function httpFailure(endpoint, response) {
  if (endpoint && [400, 429].includes(response.status)) {
    try {
      const code = (await response.json())?.error?.code
      if (['string', 'number'].includes(typeof code) && Object.hasOwn(glmErrors, code))
        return { reason: glmErrors[code], providerCode: String(code) }
    } catch {
      // An unreadable error body must not hide the HTTP status or expose its text.
    }
  }
  return { reason: 'http' }
}

function retryDelay(response) {
  const value = response.headers.get('retry-after')
  if (value && /^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value ?? '')
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 1000
}

// One deadline for both sends, body reads and backoff. Never echo rejected content into a retry.
export async function requestDraft({ url, key, body, send, validate, onAttempt }) {
  const endpoint = endpointKind(url)
  if (endpoint && /\/v4\/?$/.test(url.pathname))
    url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions'
  const budget = 90_000
  const deadline = performance.now() + budget
  const signal = AbortSignal.timeout(budget)
  let correction = ''
  for (let i = 0; i < 2 && !signal.aborted; i++) {
    const start = performance.now()
    const [system, input] = body.messages
    let draft = null,
      outcome,
      httpStatus,
      delay = 0,
      retry = false
    try {
      const response = await send(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          ...body,
          messages: [{ ...system, content: system.content + correction }, input],
        }),
      })
      httpStatus = response.status
      if (!response.ok) {
        outcome = await httpFailure(endpoint, response)
        retry =
          ['rate_limit', 'busy'].includes(outcome.reason) ||
          (outcome.reason === 'http' && [408, 429, 500, 502, 503, 504].includes(httpStatus))
        if (retry) delay = retryDelay(response)
      } else {
        draft = await responseDraft(response, validate)
        outcome = { reason: draft.items.length || draft.headline ? 'ok' : 'empty' }
      }
    } catch (error) {
      if (error instanceof DraftError) {
        outcome = { reason: error.reason, field: error.field }
        retry = !['filtered', 'response_size'].includes(error.reason)
        correction =
          '\n上次未通过检查（' + descriptions[error.reason] + '）。请按原始资料重新生成完整 JSON。'
      } else {
        outcome = {
          reason: signal.aborted || error?.name === 'TimeoutError' ? 'timeout' : 'network',
        }
        retry = true
        delay = 1000
      }
    }
    onAttempt({
      ...outcome,
      endpoint,
      httpStatus,
      elapsedMs: Math.round(performance.now() - start),
    })
    if (i || !retry || signal.aborted || performance.now() + delay >= deadline) return draft
    if (delay) {
      try {
        await wait(delay, undefined, { signal })
      } catch {
        return null
      }
    }
  }
  return null
}
