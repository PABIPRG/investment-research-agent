import { productFetch } from '../transport.js'
import { deliverableDownloadPath } from './bridge.js'

type DeliveredFile = { filename: string; blob: Blob }

export class FilePermissionError extends Error {}

/** Keep DSH's event coordinates. Never follow the URL or accept a file path from a card. */
export async function readDeliveredFile(
  actionUrl: string,
  signal: AbortSignal,
): Promise<DeliveredFile> {
  const coordinates = new URL(actionUrl, 'https://localhost/').searchParams
  if (
    coordinates.size !== 3 ||
    !coordinates.get('sessionId') ||
    !/^\d+$/.test(coordinates.get('seq') ?? '') ||
    !/^\d+$/.test(coordinates.get('index') ?? '') ||
    !Number.isSafeInteger(Number(coordinates.get('index')))
  )
    throw Error('missing delivery coordinates')
  const response = await productFetch(deliverableDownloadPath + '?' + coordinates, { signal })
  if (response.status === 403) throw new FilePermissionError()
  if (!response.ok) throw Error('download failed')
  const encoded = response.headers
    .get('Content-Disposition')
    ?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  if (!encoded) throw Error('filename missing')
  const filename = decodeURIComponent(encoded)
  if (!filename || /[\\/\0\r\n]/.test(filename)) throw Error('invalid filename')
  const blob = await response.blob()
  signal.throwIfAborted()
  return { blob, filename }
}

export function previewKind({ blob, filename }: DeliveredFile) {
  const type = blob.type.split(';')[0].trim()
  if (type === 'image/svg+xml' && filename.endsWith('.svg')) return 'svg'
  if (type === 'text/html' && filename.endsWith('.html')) return 'html'
  return undefined
}
