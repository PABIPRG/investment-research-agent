export const webPushPaths = ['/api/huohuo/webpush', '/api/huohuo/webpush-command'] as const
/** DSH authenticates owner/origin; this bridge fixes all sidecar paths and trusted origin. */
export function createWebPushBridge(address: string, token: string) {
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
    throw Error('推送 API 配置无效')
  return async (request: Request): Promise<Response> => {
    const reply = (status: number, value: unknown) =>
      Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
    const url = new URL(request.url)
    let path = '/notifications/webpush',
      body: string | undefined
    if (url.search) return reply(400, { detail: '请求参数无效' })
    if (request.method === 'GET' && url.pathname === webPushPaths[0]) {
      // Read-only projection contains device labels and endpoint hashes, never endpoint keys.
    } else if (request.method === 'POST' && url.pathname === webPushPaths[1]) {
      if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
        return reply(400, { detail: '需要 JSON 请求' })
      const raw = await request.text()
      if (raw.length > 10000) return reply(400, { detail: '请求过大' })
      let value: any
      try {
        value = JSON.parse(raw)
      } catch {
        return reply(400, { detail: '无效请求' })
      }
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return reply(400, { detail: '无效请求' })
      const keys = Object.keys(value).sort().join(',')
      if (value.operation === 'initialize' && keys === 'operation') body = '{}'
      else if (
        value.operation === 'remove' &&
        keys === 'expected_revision,id,operation' &&
        Number.isInteger(value.expected_revision) &&
        value.expected_revision >= 1 &&
        typeof value.id === 'string' &&
        /^[A-Za-z0-9_-]{1,100}$/.test(value.id)
      )
        body = JSON.stringify({ id: value.id, expected_revision: value.expected_revision })
      else if (
        value.operation === 'subscribe' &&
        keys === 'label,operation,subscription' &&
        typeof value.label === 'string' &&
        value.label.length <= 80
      ) {
        let origin: URL
        try {
          origin = new URL(request.headers.get('Origin') || '')
        } catch {
          return reply(403, { detail: '请从当前火火页面启用推送' })
        }
        if (
          !['http:', 'https:'].includes(origin.protocol) ||
          origin.origin !== request.headers.get('Origin') ||
          origin.host !== request.headers.get('Host')
        )
          return reply(403, { detail: '订阅来源与当前火火地址不一致' })
        body = JSON.stringify({
          subscription: value.subscription,
          label: value.label,
          origin: origin.origin,
        })
      } else return reply(400, { detail: '推送操作参数无效' })
      path += '/' + value.operation
    } else return reply(405, { detail: '不支持的请求' })
    try {
      const response = await fetch(new URL(path, base), {
        method: request.method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      })
      return reply(response.status, await response.json())
    } catch {
      return reply(503, {
        detail: body ? '连接中断，请刷新核对设备状态后重试。' : '后台暂时不可用，请重试。',
      })
    }
  }
}
