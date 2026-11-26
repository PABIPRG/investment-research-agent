/** Stable public failure vocabulary; never forwards provider error text or metadata. */
export const relayErrors: Record<string, string> = {
  NO_ADAPTER: '所选模型服务未安装或未启用。请打开账号菜单 → 设置 → 模型，选择已启用的模型服务；需要该服务时先在 DSH 安装并启用对应适配器。配置后由你确认重新执行。', NO_MODEL: '尚未选择模型。请打开账号菜单 → 设置 → 模型，配置并选择默认模型，再确认重新执行。',
  MISSING_CREDENTIAL: '所选模型缺少凭据。请打开账号菜单 → 设置 → 模型，在安全表单填写后确认重新执行。',
  INVALID_CREDENTIAL: '所选模型凭据不可用。请打开账号菜单 → 设置 → 模型，检查配置后确认重新执行。',
  AUTH: '所选模型认证失败。请打开账号菜单 → 设置 → 模型，检查认证状态后确认重新执行。', RATE_LIMIT: '所选模型暂时限流。请稍后确认重新执行，本次不会自动重试。', QUOTA: '所选模型额度不足。请检查服务额度或在设置 → 模型中更换模型，再确认重新执行。',
  UNSUPPORTED_REASONING_EFFORT: '宿主模型不支持所选推理级别。', INVALID_MODEL_REASONING: '宿主模型推理能力信息无效。',
  NETWORK: '所选模型连接失败。请检查网络和服务地址，再确认重新执行。',
  CONTEXT_WINDOW_EXCEEDED: '请求超过宿主模型上下文限制。',
  TIMEOUT: '所选模型调用超时。请稍后确认重新执行，本次不会自动重试。', ABORTED: '模型调用已取消。',
  MODEL_ERROR: '宿主模型调用失败。', RELAY_PROTOCOL: '宿主模型响应不完整或格式无效。',
  RELAY_FORBIDDEN: '本次模型调用权限已失效或超出授权范围。',
}
export function safeFailure(error: unknown) {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && Object.hasOwn(relayErrors, error.code) ? error.code : 'MODEL_ERROR'
  return { code, message: relayErrors[code] }
}

/** Only typed allowlisted failures are model diagnostics; never classify raw SDK text. */
export function modelFailureResult(error: unknown) {
  if (!error || typeof error !== 'object' || !('code' in error)
    || typeof error.code !== 'string' || !Object.hasOwn(relayErrors, error.code)) return undefined
  const safe = safeFailure(error)
  return { status: 'failed' as const, failure_code: ['NO_ADAPTER', 'NO_MODEL', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'AUTH', 'UNSUPPORTED_REASONING_EFFORT', 'INVALID_MODEL_REASONING'].includes(safe.code)
    ? 'model_configuration' : 'model_call_failed', error: `[${safe.code}] ${safe.message}` }
}
