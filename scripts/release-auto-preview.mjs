import { setTimeout as delay } from 'node:timers/promises'
import { licenseFiles } from './license-files.mjs'

const minute = 60_000
const quietWindow = 10 * minute
const gateTimeout = 35 * minute

// Match package inputs, including shipped Markdown (skills, plugin README and licenses).
// Compare complete trees, so a final documentation commit cannot hide an earlier feature.
function affectsPackage(file) {
  return (
    /^(?:product|distribution|runtime|sidecar\/huohuo|packages\/dsh-plugin)\//.test(file) ||
    /^(?:package\.json|npm-shrinkwrap\.json|tsconfig\.json)$/.test(file) ||
    /^scripts\/(?:pack-dsh-plugin|build-chat-ui|strategy-downloads|license-files|generate-research-tools|generate-entity-presentation)\.mjs$/.test(
      file,
    ) ||
    file === 'scripts/build-strategy-kit.py' ||
    licenseFiles.includes(file)
  )
}

export async function previewEligibility({
  repository,
  source,
  runId,
  baseline,
  versions,
  git,
  api,
  gates,
  now = Date.now,
  sleep = delay,
}) {
  const root = 'repos/' + repository
  const current = async () => {
    const sha = (await api(root + '/git/ref/heads/main')).object?.sha
    if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw Error('无法确认 main 当前提交。')
    return sha === source
  }
  const superseded = '主线已有更新，留给最新提交处理。'
  if (!(await current())) return superseded
  if (Object.values(versions).some((entry) => entry.huohuo?.previewSource === source))
    return '该提交的预览包已发布，无需重复上传。'
  // A preview has no GitHub release. Store its source in npm. Older default installations
  // and formal releases already have matching Git tags.
  const base =
    versions[baseline].huohuo?.previewSource ??
    (await git('rev-parse', '--verify', 'refs/tags/huohuo-dsh-v' + baseline + '^{commit}')).trim()
  if (!/^[a-f0-9]{40}$/.test(base)) throw Error('无法核对上一版的源码提交。')
  if (base === source) return '该提交已发布。'
  await git('merge-base', '--is-ancestor', base, source)
  const files = await git('diff', '--name-only', '-z', '--no-renames', base, source, '--')
  if (!files.split('\0').some(affectsPackage)) return '相对上一版没有影响安装包的变化。'

  // Count time in the release queue, but do not use user-controlled commit timestamps.
  const run = await api(root + '/actions/runs/' + runId)
  const created = Date.parse(run.created_at)
  if (
    run.head_sha !== source ||
    run.head_branch !== 'main' ||
    run.event !== 'push' ||
    !Number.isFinite(created) ||
    created > now() + minute
  )
    throw Error('无法确认主线发布运行的提交和时间。')
  const start = now()
  for (;;) {
    const remaining = created + quietWindow - now()
    if (remaining <= 0) {
      const status = await gates()
      if (status.state === 'success') return (await current()) ? null : superseded
      if (status.state === 'failed' || now() - start >= gateTimeout)
        return status.workflow + ' 主线检查未通过或等待超时，跳过自动发布。'
    }
    await sleep(remaining > 0 ? Math.min(minute, remaining) : minute)
    if (!(await current())) return superseded
  }
}
