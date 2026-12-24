import { basename, isAbsolute, resolve } from 'node:path'
import type { WorkspaceFiles } from '../../chat/workspace-files.js'

/** Native present refers to the current file. The caller obtains both root and
 * path from DSH session data, never from a path supplied by the browser. */
export async function downloadWorkspaceFile(
  access: WorkspaceFiles,
  root: string,
  path: string,
  signal: AbortSignal,
): Promise<Response> {
  const { fs } = access
  // Older present events retain the original relative path. Only the stored
  // session root can anchor it. Keep checking the resolved target for redirects.
  if (!isAbsolute(root)) throw Error('无法确认交付时的会话目录')
  const expected = isAbsolute(path) ? path : resolve(root, path)
  const file = await access.forPreview(root, path, signal)
  if (fs.processPath(file) !== expected) throw Error('交付文件位置已改变')
  const initial = await fs.stat(file, signal)
  if (initial?.type !== 'file' || initial.size === undefined) throw Error('交付文件不可用')
  const size = initial.size
  let offset = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      signal.throwIfAborted()
      if (offset === size) return controller.close()
      const current = await access.forPreview(root, path, signal)
      if (current.targetKey !== file.targetKey) throw Error('文件位置已改变')
      const bytes = await fs.readByteRange(
        file,
        { offset, length: Math.min(512 * 1024, size - offset) },
        signal,
      )
      if (!bytes.length || (await fs.stat(file, signal))?.version !== initial.version)
        throw Error('文件已改变，请重新下载')
      controller.enqueue(bytes)
      offset += bytes.length
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition':
        "attachment; filename*=UTF-8''" +
        encodeURIComponent(basename(path)).replace(
          /['()*]/g,
          (c) => '%' + c.charCodeAt(0).toString(16),
        ),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'no-store',
    },
  })
}
