import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const packageName = '@pab-iprg/huohuo-dsh'
const registryUrl = `https://registry.npmjs.org/${encodeURIComponent(packageName)}`
export const releaseTags = (promoteLatest, syncNext) => [
  'preview', ...(promoteLatest || syncNext ? ['latest'] : []), ...(syncNext ? ['next'] : []),
]
async function fetchMetadata() {
  // Anonymous public read: publishing credentials and npm CLI caches are not used.
  const response = await fetch(registryUrl, {
    headers: { accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(15_000),
  })
  return { status: response.status, data: response.ok ? await response.json() : undefined }
}
export async function waitForNpmRelease({ version, integrity = '', tags = ['preview'],
  timeoutMs = 30 * 60_000, pollMs = 15_000,
  fetchMetadata: query = fetchMetadata, now = Date.now, sleep = delay, log = console.log,
}) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-preview\.(0|[1-9]\d*)$/.test(version))
    throw new Error('版本必须使用 X.Y.Z-preview.N 格式。')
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
        if (published?.dist?.integrity && integrity && published.dist.integrity !== integrity)
          throw new Error('npm 精确版本的摘要与本次上传包摘要不一致，已停止验证。请核对构建产物和版本。')
        const tagState = tags.map(tag => `${tag}=${data?.['dist-tags']?.[tag] ?? '未出现'}`).join('，')
        if (published?.version === version && published.dist?.integrity &&
            tags.every(tag => data?.['dist-tags']?.[tag] === version)) {
          log(`npm 验证通过：${version}，${integrity ? '完整性摘要一致' : '完整性摘要已读取'}，${tagState}`)
          return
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
  if (process.env.PUBLISHED_THIS_RUN === 'true' && !process.env.EXPECTED_INTEGRITY) {
    console.error('缺少本次上传包的摘要，无法验证发布产物。')
    process.exitCode = 1
  } else waitForNpmRelease({
    version: process.env.RELEASE_VERSION,
    integrity: process.env.EXPECTED_INTEGRITY,
    tags: releaseTags(process.env.PROMOTE_LATEST === 'true', process.env.SYNC_NEXT === 'true'),
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}
