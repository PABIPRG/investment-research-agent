/** Called only through DSH's authenticated, same-origin fetch carrier. */
export const browserLoginPath = '/api/huohuo/browser-login-url'
export function createBrowserLoginBridge(authenticatedUrl: (base: string) => string) {
  return async (request: Request): Promise<Response> => {
    const reply = (status: number, data: unknown) =>
      Response.json(data, {
        status,
        headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      })
    const url = new URL(request.url)
    if (request.method !== 'POST' || url.pathname !== browserLoginPath || url.search)
      return reply(405, { detail: '请从访问与登录设置获取链接。' })
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json')
      return reply(400, { detail: '请求格式无效。' })
    const body = await request.text()
    if (body.trim() !== '{}') return reply(400, { detail: '不接受登录目标或凭据参数。' })
    // A fixed base prevents request/forwarded headers from selecting the credential destination.
    // The browser restores its current, already trusted origin; no internal port is exposed.
    try {
      const login = new URL(authenticatedUrl('http://127.0.0.1/'))
      if (
        login.origin !== 'http://127.0.0.1' ||
        login.pathname !== '/' ||
        login.hash ||
        login.searchParams.getAll('token').length !== 1 ||
        [...login.searchParams.keys()].some((k) => k !== 'token') ||
        !login.searchParams.get('token')
      )
        throw Error('unexpected DSH URL')
      return reply(200, { path: '/' + login.search })
    } catch {
      return reply(503, { detail: '暂时无法获取登录链接，请稍后重试。' })
    }
  }
}
