import { productFetch } from '../transport.js'
import { readFailure, type ReadFailure } from './read-failure.js'
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public kind?: ReadFailure['kind'],
  ) {
    super(message)
  }
}
/** Fixed product-relative routes only; authentication remains with DSH. */
export async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const get = body === undefined
  const response = await productFetch(`api/huohuo/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    cache: 'no-store',
  }).catch((error) => {
    if (!get || signal?.aborted) throw error
    throw new ApiError(readFailure(error).title, 0, readFailure(error).kind)
  })
  // Check access/status before parsing: an HTML login/gateway page is still a failed read.
  if (!response.ok && (get || response.status === 401 || response.status === 403)) {
    const failure = readFailure({ status: response.status })
    const detail = await response.json().catch(() => undefined)
    if (
      response.status === 502 &&
      (detail?.error === 'response_too_large' || detail?.detail === '响应过大，请缩小查询范围')
    ) {
      const oversized = readFailure({ status: response.status, kind: 'oversized' })
      throw new ApiError(oversized.title, response.status, oversized.kind)
    }
    throw new ApiError(failure.title, response.status, failure.kind)
  }
  const data = await response.json().catch((error) => {
    if (!get || signal?.aborted) throw error
    throw new ApiError(readFailure(new SyntaxError()).title, response.status, 'response')
  })
  if (!response.ok)
    throw new ApiError(
      response.status === 403
        ? '无权访问此实例，请重新连接。'
        : data.detail || '暂时无法完成，请重试。',
      response.status,
    )
  return data as T
}
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : '暂时无法完成，请重试。'
