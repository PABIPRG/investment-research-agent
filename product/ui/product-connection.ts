export type ProductConnection = { api: string; token: string; scope?: string }
export type ProductConnectionResolver = () => Promise<ProductConnection | undefined>

/** Resolve once per request. A stale page must never submit to a newly selected instance. */
export function createProductRequest(
  resolve: ProductConnectionResolver,
  create: (value: ProductConnection) => (request: Request) => Promise<Response>,
) {
  return async (request: Request): Promise<Response> => {
    const fail = (status: number, detail: string) =>
      Response.json({ detail }, { status, headers: { 'Cache-Control': 'no-store' } })
    let value: ProductConnection | undefined
    try {
      value = await resolve()
    } catch {
      return fail(503, '火火连接暂不可用，请到设置检查连接。')
    }
    if (!value) return fail(503, '尚未连接火火，请到设置 → 火火连接选择实例。')
    if (
      value.scope &&
      (request.headers.get('X-Huohuo-Instance') ??
        (request.method === 'GET'
          ? new URL(request.url).searchParams.get('huohuoInstance')
          : null)) !== value.scope
    )
      return fail(409, '火火连接已变化，请刷新页面后重新核对操作。')
    return create(value)(request)
  }
}
