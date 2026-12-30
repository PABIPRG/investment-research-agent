import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { packageName, registryUrl, validateVersion } from './release-plan.mjs'

export function selectedTags(value) {
  if (!['preview', 'next', 'latest', 'latest,next'].includes(value)) throw Error('未指定有效的 npm 验证标签。')
  return value.split(',')
}

export async function checkDownload(metadata, download = fetch) {
  const url = new URL(metadata.dist.tarball)
  if (url.origin !== 'https://registry.npmjs.org' || url.username || url.password)
    throw Error('安装包下载地址不是 npm 官方注册表。')
  const response = await download(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw Error('下载 npm 安装包失败，HTTP ' + response.status)
  const bytes = Buffer.from(await response.arrayBuffer())
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== metadata.dist.integrity)
    throw Error('公开下载的安装包摘要与 npm 精确版本不符。')
  return createHash('sha256').update(bytes).digest('hex')
}
async function fetchMetadata() {
  // Anonymous public read: publishing credentials and npm CLI caches are not used.
  const response = await fetch(registryUrl, {
    headers: { accept: 'application/json' }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  return { status: response.status, data: response.ok ? await response.json() : undefined }
}
export async function waitForNpmRelease({ version, integrity = '', tags = ['preview'], previewSource,
  timeoutMs = 30 * 60_000, pollMs = 15_000,
  fetchMetadata: query = fetchMetadata, now = Date.now, sleep = delay, log = console.log,
}) {
  validateVersion(version)
  const started = now(), deadline = started + timeoutMs
  let lastState = '尚未查询', attempt = 0
  while (now() < deadline) {
    let response
    try { response = await query() }
    catch { lastState = '网络请求失败或超时，将重试' }
    if (response) {
      const { status, data } = response
      if (status === 401 || status === 403) throw new Error(`npm 公开回读被拒绝（HTTP ${status}），请检查访问配置。`)
      if (status === 200) {
        const published = data?.versions?.[version]
        if (published && (data.name !== packageName || published.name !== packageName))
          throw Error('npm 回读包名与目标插件不符。')
        if (published?.dist?.integrity && integrity && published.dist.integrity !== integrity)
          throw new Error('npm 精确版本的摘要与本次上传包摘要不一致，已停止验证。请核对构建产物和版本。')
        const tagState = tags.map(tag => `${tag}=${data?.['dist-tags']?.[tag] ?? '未出现'}`).join('，')
        if (published?.version === version && published.dist?.integrity &&
            tags.every(tag => data?.['dist-tags']?.[tag] === version)) {
          if (previewSource && published.huohuo?.previewSource !== previewSource)
            throw Error('npm 预览包的源码提交缺失或与本次构建不符，请核对已上传的包。')
          log(`npm 验证通过：${version}，${integrity ? '完整性摘要一致' : '完整性摘要已读取'}，${tagState}`)
          return published
        }
        lastState = `${published?.dist?.integrity ? '版本已公开' : '版本或摘要尚未公开'}；${tagState}`
      } else if (status === 404) lastState = 'HTTP 404，版本尚未公开，npm 可能仍在处理'
      else if (status === 429 || status >= 500) lastState = `HTTP ${status}，npm 查询暂不可用，将重试`
      else throw new Error(`npm 公开回读失败（HTTP ${status}），请检查注册表响应。`)
    }
    log(`第 ${++attempt} 次回读，已等待 ${Math.floor((now() - started) / 1000)} 秒：${lastState}`)
    const remaining = deadline - now()
    if (remaining > 0) await sleep(Math.min(pollMs, remaining))
  }
  throw new Error(`npm 最终验证等待超时：${lastState}。上传或标签更新不会因此撤销；请检查 npm 处理状态，勿直接重新发布同一版本。`)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { RELEASE_VERSION: version, EXPECTED_INTEGRITY: integrity, VERIFY_TAGS, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env
  if (process.env.PUBLISHED_THIS_RUN !== 'false' && !integrity) throw Error('缺少上一步的安装包摘要，无法验证发布产物。')
  const tags = selectedTags(VERIFY_TAGS)
  const previewSource = VERIFY_TAGS === 'preview' ? process.env.GITHUB_SHA : undefined
  const metadata = await waitForNpmRelease({ version, integrity, tags, previewSource })
  const sha256 = await checkDownload(metadata)
  if (GITHUB_OUTPUT) await appendFile(GITHUB_OUTPUT, `integrity=${metadata.dist.integrity}\nsha256=${sha256}\n`)
  if (GITHUB_STEP_SUMMARY) await appendFile(GITHUB_STEP_SUMMARY,
    `### 已验证 npm ${version}（${tags.join('、')}）\n\n已核对包名、版本、公开下载和 SHA-512。安装包 SHA-256 为 ${sha256}。\n`)
}
