import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rename, rm, realpath, symlink, link, lstat, copyFile } from 'node:fs/promises'
import { dirname, join, resolve, sep, posix } from 'node:path'
import { createGunzip } from 'node:zlib'
import type { Artifact } from './release.js'

export async function verifyArtifact(path: string, artifact: Artifact): Promise<void> {
  const digest = createHash('sha256'), integrity = createHash('sha512')
  let bytes = 0
  for await (const chunk of createReadStream(path)) { bytes += chunk.length; digest.update(chunk); integrity.update(chunk) }
  if (bytes !== artifact.downloadBytes || digest.digest('hex') !== artifact.sha256
    || ('integrity' in artifact && artifact.integrity !== `sha512-${integrity.digest('base64')}`)) throw new Error('下载产物大小或摘要不符')
}

export type DownloadProgress = (event: {
  status: 'probing' | 'start' | 'receiving' | 'verified' | 'cached' | 'retry' | 'failed'; bytes: number; host?: string
}) => void

class RetryableDownload extends Error {}

/** Only verified complete files survive a transfer attempt. */
export async function downloadArtifact(artifact: Artifact, path: string, fetcher: typeof fetch = fetch, progress?: DownloadProgress, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  try { await verifyArtifact(path, artifact); progress?.({ status: 'cached', bytes: artifact.downloadBytes }); return }
  catch (e: any) { if (e.code !== 'ENOENT') throw e }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const sources = [...new Set([artifact.url, ...(artifact.mirrors ?? [])])]
  if (sources.length > 1) {
    progress?.({ status: 'probing', bytes: 0 })
    const results = await Promise.all(sources.map(async source => {
      const started = performance.now()
      try {
        const response = await requestSource(artifact, source, fetcher, AbortSignal.any([AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]), 'HEAD')
        await response.body?.cancel()
        return { source, latency: response.ok ? performance.now() - started : Infinity }
      } catch { return { source, latency: Infinity } }
    }))
    // A server can decline HEAD and still serve GET. Keep it available as a fallback.
    results.sort((a, b) => a.latency - b.latency)
    sources.splice(0, sources.length, ...results.map(result => result.source))
  } else if (!artifact.bundled) sources.push(artifact.url)
  for (const [index, source] of sources.entries()) {
    signal?.throwIfAborted()
    const host = artifact.bundled ? undefined : new URL(source).hostname
    progress?.({ status: 'start', bytes: 0, host })
    try {
      await transfer(artifact, path, source, fetcher, bytes => progress?.({ status: 'receiving', bytes, host }), signal)
      progress?.({ status: 'verified', bytes: artifact.downloadBytes, host })
      return
    } catch (error) {
      if (!(error instanceof RetryableDownload)) throw error
      if (index === sources.length - 1) throw new Error(`${host} 下载未完成（${error.message}）。请检查网络后重跑，已校验的文件会复用。`, { cause: error })
      progress?.({ status: 'retry', bytes: 0, host })
    }
  }
}

async function requestSource(artifact: Artifact, source: string, fetcher: typeof fetch, signal: AbortSignal,
  method: 'GET' | 'HEAD', onResponse?: () => void): Promise<Response> {
  const allowed = new Set([new URL(source).hostname, ...(artifact.redirectHosts ?? [])])
  let url = source
  for (let redirects = 0; redirects <= 4; redirects++) {
    const next = new URL(url)
    if (next.protocol !== 'https:' || next.username || next.password || !allowed.has(next.hostname)) throw new Error('下载重定向不在固定发行允许来源内')
    const response = await fetcher(url, { signal, method, redirect: 'manual' })
    onResponse?.()
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location || redirects === 4) throw new Error('下载重定向无效或过多')
    url = new URL(location, url).href
  }
  throw new Error('下载未返回响应')
}

async function transfer(artifact: Artifact, path: string, source: string, fetcher: typeof fetch, onBytes: (bytes: number) => void, externalSignal?: AbortSignal) {
  const pending = `${path}.${randomUUID()}.partial`
  const handle = await open(pending, 'wx', 0o600)
  const idle = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const keepAlive = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45_000); timer.unref() }
  const signal = AbortSignal.any([idle.signal, AbortSignal.timeout(30 * 60_000), ...(externalSignal ? [externalSignal] : [])])
  // Recovery fetchers own idle timing until their verified local response is ready.
  if (!artifact.bundled) keepAlive()
  try {
    const response = await requestSource(artifact, source, fetcher, signal, 'GET', keepAlive)
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      if (!artifact.bundled && (response.status === 408 || response.status === 429 || response.status >= 500 || (artifact.mirrors?.length && [403, 404].includes(response.status)))) {
        throw new RetryableDownload(`HTTP ${response.status}`)
      }
      throw new Error(`下载失败：HTTP ${response.status}`)
    }
    let received = 0
    for await (const chunk of response.body) {
      received += chunk.byteLength
      keepAlive()
      if (received > artifact.downloadBytes) throw new Error('下载超过发行清单大小')
      await handle.writeFile(chunk)
      onBytes(received)
    }
    await handle.sync(); await handle.close()
    await verifyArtifact(pending, artifact)
    await rename(pending, path)
  } catch (error) {
    externalSignal?.throwIfAborted()
    if (!artifact.bundled && signal.aborted) throw new RetryableDownload(idle.signal.aborted ? '连续 45 秒未收到数据' : '超过单次下载时限', { cause: error })
    if (!artifact.bundled && error instanceof TypeError) throw new RetryableDownload('网络连接中断', { cause: error })
    throw error
  } finally { clearTimeout(timer!); await handle.close().catch(() => {}); await rm(pending, { force: true }) }
}

export function validateArchiveName(path: string, platform: NodeJS.Platform = process.platform): void {
  if (!path || path.includes('\\') || path.includes('\0') || path.startsWith('/') || /^[A-Za-z]:/.test(path)
    || path.split('/').includes('..')) throw new Error('压缩包路径越界')
  if (platform === 'win32' && path.split('/').some(part => part && part !== '.' && (
    /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part)
    || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(part.split('.')[0].trimEnd())
  ))) throw new Error('压缩包含 Windows 不支持的路径名称')
}

function safePath(root: string, path: string): string {
  validateArchiveName(path)
  const target = resolve(root, path)
  if (target !== root && !target.startsWith(root + sep)) throw new Error('压缩包路径越界')
  return target
}

/** Streaming tar.gz extractor. Links are deferred until all regular files are complete. */
export async function extractArchive(archive: string, root: string, expandedLimit: number, allowedFiles?: ReadonlySet<string>): Promise<void> {
  root = resolve(root)
  await mkdir(root, { mode: 0o700 }) // caller owns a fresh staging directory
  root = await realpath(root)
  const stream = createReadStream(archive).pipe(createGunzip())
  const iterator = stream[Symbol.asyncIterator]()
  let buffer = Buffer.alloc(0), expanded = 0, count = 0
  const take = async (size: number): Promise<Buffer> => {
    while (buffer.length < size) {
      const next = await iterator.next()
      if (next.done) throw new Error('压缩包提前结束')
      buffer = Buffer.concat([buffer, Buffer.from(next.value)])
    }
    const value = buffer.subarray(0, size); buffer = buffer.subarray(size); return value
  }
  const string = (b: Buffer) => b.toString('utf8').replace(/\0.*$/s, '')
  const links: { target: string; source: string; symbolic: boolean; text: string }[] = []
  let pax: Record<string, string> = {}
  try {
    while (true) {
      const header = await take(512)
      if (header.every(byte => byte === 0)) break
      if (++count > 200_000) throw new Error('压缩包文件数超限')
      const checksum = parseInt(string(header.subarray(148, 156)).trim(), 8)
      const actual = header.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0)
      if (checksum !== actual) throw new Error('压缩包头校验失败')
      const sizeText = string(header.subarray(124, 136)).trim()
      if (!/^[0-7]+$/.test(sizeText)) throw new Error('压缩包文件大小无效')
      const size = parseInt(sizeText, 8), kind = String.fromCharCode(header[156] || 48)
      expanded += size
      if (!Number.isSafeInteger(size) || expanded > expandedLimit) throw new Error('解压超过发行预算')
      if (kind === 'x') {
        if (size > 64 * 1024) throw new Error('压缩包扩展头超限')
        const data = await take(size); let offset = 0; pax = {}
        while (offset < data.length) {
          const space = data.indexOf(32, offset), length = Number(data.subarray(offset, space).toString())
          if (space < 0 || !Number.isSafeInteger(length) || length <= space - offset + 1 || offset + length > data.length) throw new Error('压缩包扩展头无效')
          const record = data.subarray(space + 1, offset + length - 1).toString('utf8'), equal = record.indexOf('=')
          if (equal < 1) throw new Error('压缩包扩展头无效')
          pax[record.slice(0, equal)] = record.slice(equal + 1); offset += length
        }
      } else {
        const prefix = string(header.subarray(345, 500))
        const name = pax.path ?? (prefix ? prefix + '/' : '') + string(header.subarray(0, 100))
        if (allowedFiles) {
          const directory = name.replace(/\/+$/, '')
          const allowed = kind === '0' ? allowedFiles.has(name)
            : kind === '5' && [...allowedFiles].some(path => path.startsWith(directory + '/'))
          if (!allowed) throw new Error('安装资源压缩包含未允许的文件或链接')
        }
        const target = safePath(root, name)
        const linkText = pax.linkpath ?? string(header.subarray(157, 257))
        if (Object.keys(pax).some(key => /sparse|size/i.test(key))) throw new Error('不支持稀疏或改写大小的压缩包')
        pax = {}
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        if (kind === '5') {
          if (size) throw new Error('目录携带数据')
          await mkdir(target, { recursive: true, mode: 0o700 })
        } else if (kind === '0') {
          const mode = parseInt(string(header.subarray(100, 108)).trim(), 8)
          const file = await open(target, 'wx', (mode & 0o111) ? 0o700 : 0o600)
          try {
            let remaining = size
            while (remaining) { const chunk = await take(Math.min(remaining, 64 * 1024)); await file.writeFile(chunk); remaining -= chunk.length }
          } finally { await file.close() }
        } else if (kind === '1' || kind === '2') {
          if (size || !linkText || linkText.startsWith('/') || linkText.includes('\\')) throw new Error('压缩包链接无效')
          const relative = kind === '2' ? posix.normalize(posix.join(posix.dirname(name), linkText)) : linkText
          links.push({ target, source: safePath(root, relative), symbolic: kind === '2', text: linkText })
        } else throw new Error(`压缩包条目类型不受支持：${kind}`)
      }
      if (size % 512) await take(512 - size % 512)
    }
    // Links may refer to another link. Resolve in bounded passes; all targets must stay inside staging.
    let pending = links
    while (pending.length) {
      const later: typeof links = []
      for (const item of pending) {
        let source: string
        try { source = await realpath(item.source) } catch (e: any) { if (e.code === 'ENOENT') { later.push(item); continue } throw e }
        if (!source.startsWith(root + sep) || !(await lstat(source)).isFile()) throw new Error('链接必须指向包内普通文件')
        // The source was resolved to a regular file within this fresh staging
        // tree. Copy on Windows so installation needs neither symlink privileges
        // nor Developer Mode. Never follow an external archive link.
        if (process.platform === 'win32') await copyFile(source, item.target, 1)
        else if (item.symbolic) await symlink(item.text, item.target)
        else await link(source, item.target)
      }
      if (later.length === pending.length) throw new Error('压缩包链接缺失或循环')
      pending = later
    }
  } finally { stream.destroy() }
}
