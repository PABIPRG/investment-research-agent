const PLACEHOLDER_RE = /^\s*<\/?file_cards(?:\s[^>]*)?>(?:\s*<\/?file_cards(?:\s[^>]*)?>)*\s*$/i
const IMAGE_FAILED_RE = /^(?:图片无法预览|Image preview unavailable)\s*·\s*(.+)$/i
const DELIVERABLE_EXT_RE = /\.(?:csv|json|xlsx|xls|html|svg)(?:$|[?#])/i
const HASHED_NAME_RE = /^(.+)-[0-9a-f]{8}\.(?:csv|json|xlsx|xls|html|svg)$/i
// 普通网页也可能承载图片，不要仅凭 .html 隐藏聊天中的其他链接。
const NON_IMAGE_FILE_RE = /(?:\.(?:csv|json|xlsx|xls)|-[0-9a-f]{8}\.html)(?:$|[?#])/i

function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function isLiteralFileCardsPlaceholder(text: string): boolean {
  return PLACEHOLDER_RE.test(text)
}

export function isDeliverableNonImageTarget(target: string): boolean {
  const trimmed = target.trim()
  if (!trimmed) return false
  if (
    trimmed.includes('/.huohuo-deliverables/') ||
    trimmed.includes('\\/.huohuo-deliverables\\') ||
    trimmed.includes('.huohuo-deliverables') ||
    trimmed.includes('/api/huohuo/deliverables/download')
  )
    return true
  try {
    const parsed = new URL(trimmed, 'http://127.0.0.1')
    const pathParam = parsed.searchParams.get('path') ?? ''
    return NON_IMAGE_FILE_RE.test(parsed.pathname) || NON_IMAGE_FILE_RE.test(pathParam)
  } catch {
    return NON_IMAGE_FILE_RE.test(trimmed)
  }
}

export function deliverableTitleVariants(cardText: string): string[] {
  const out = new Set<string>()
  for (const rawLine of cardText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !DELIVERABLE_EXT_RE.test(line)) continue
    out.add(normalizeLabel(line))
    const withoutExt = line.replace(DELIVERABLE_EXT_RE, '')
    if (withoutExt) out.add(normalizeLabel(withoutExt))
    const hashed = HASHED_NAME_RE.exec(line)
    if (hashed?.[1]) out.add(normalizeLabel(hashed[1]))
  }
  return [...out]
}

export function isDeliverableImageMisrender(
  text: string,
  deliveredVariants: readonly string[],
): boolean {
  const match = IMAGE_FAILED_RE.exec(text.trim())
  if (!match) return false
  const label = match[1].trim()
  if (!label) return false
  if (isDeliverableNonImageTarget(label)) return true
  if (!deliveredVariants.length) return false
  const normalized = normalizeLabel(label)
  return deliveredVariants.includes(normalized)
}
