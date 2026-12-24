import { reminderDestination } from '../notification-entry/target.js'
export type PushPayload = {
  id: string
  title: string
  body: string
  url: string
  expires_at: number
}
/** Push messages never select another origin, authenticated query, or arbitrary route. */
export function safePushUrl(value: unknown, origin: string): string | null {
  if (typeof value !== 'string' || value.length > 2400) return null
  try {
    const url = new URL(value, origin)
    if (
      url.origin !== origin ||
      url.pathname !== '/huohuo/open' ||
      url.search ||
      url.username ||
      url.password ||
      !reminderDestination(url.hash)
    )
      return null
    return url.href
  } catch {
    return null
  }
}
export function safePushPayload(
  value: unknown,
  origin: string,
  now = Date.now() / 1000,
): PushPayload | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>,
    url = safePushUrl(row.url, origin)
  if (
    !url ||
    typeof row.id !== 'string' ||
    !/^[A-Za-z0-9:_-]{1,200}$/.test(row.id) ||
    typeof row.expires_at !== 'number' ||
    !Number.isFinite(row.expires_at) ||
    row.expires_at <= now
  )
    return null
  if (
    typeof row.title !== 'string' ||
    row.title.length > 100 ||
    typeof row.body !== 'string' ||
    row.body.length > 500
  )
    return null
  return {
    id: row.id,
    title: row.title || '火火 · 新提醒',
    body: row.body || '有新的事项需要查看。',
    url,
    expires_at: row.expires_at,
  }
}
