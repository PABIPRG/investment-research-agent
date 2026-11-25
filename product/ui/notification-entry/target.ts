import { parseProductLink } from '../navigation.js'

/** Destinations are product coordinates, never caller-provided redirect URLs. */
export function reminderDestination(hash: string): string | null {
  return hash.startsWith('#') && hash.length <= 2048 && parseProductLink(hash) ? '/' + hash : null
}

/** A pasted launch URL supplies only its credential; its destination is never followed. */
export function authenticationToken(input: string, origin: string): string | null {
  let token = input.trim()
  if (token.includes('://')) {
    try {
      const url = new URL(token)
      if (
        url.origin !== origin ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.searchParams.getAll('token').length !== 1 ||
        [...url.searchParams.keys()].some((key) => key !== 'token')
      )
        return null
      token = url.searchParams.get('token')!
    } catch {
      return null
    }
  }
  return /^[A-Za-z0-9_-]{16,512}$/.test(token) ? token : null
}

/** Copy only the public return entry and a validated coordinate, never the current query. */
export function reminderCopyUrl(origin: string, hash: string): string | null {
  if (!reminderDestination(hash)) return null
  try {
    const base = new URL(origin)
    if (!['http:', 'https:'].includes(base.protocol) || base.origin !== origin) return null
    return new URL('/huohuo/open' + hash, base).href
  } catch {
    return null
  }
}
/** The protected host supplies a relative root credential, never an arbitrary login destination. */
export function browserLoginUrl(path: string, origin: string): string | null {
  try {
    if (!path.startsWith('/?token=')) return null
    const url = new URL(path, origin)
    if (url.hash || !authenticationToken(url.href, origin)) return null
    return url.href
  } catch {
    return null
  }
}
