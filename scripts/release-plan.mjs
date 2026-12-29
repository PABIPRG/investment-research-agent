import { appendFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'

export const packageName = '@pab-iprg/huohuo-dsh'
export const registryUrl = 'https://registry.npmjs.org/' + encodeURIComponent(packageName)
export const operations = {
  dry: '仅演练（不发布）',
  preview: '发布预览版（preview）',
  stable: '发布正式版（先 next，验包后切到 latest）',
  resume: '恢复正式发布（不重复上传）',
  sync: '同步 next（与 latest 对齐）',
}

// This module also runs before dependencies are installed and in the exported source.
export function validateVersion(version) {
  const match =
    typeof version === 'string' &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-preview\.(0|[1-9]\d*))?$/.exec(version)
  if (!match || match.slice(1).some((n) => n !== undefined && !Number.isSafeInteger(+n)))
    throw Error('版本必须使用 X.Y.Z 或 X.Y.Z-preview.N 格式。')
  return match.slice(1).map((n) => (n === undefined ? Infinity : +n))
}

export function compareVersions(left, right) {
  const a = validateVersion(left),
    b = validateVersion(right)
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1
  return 0
}

export function planRelease({ operation, version, ref, data }) {
  if (ref !== 'refs/heads/main') throw Error('只能从 main 手动运行。')
  const mode = Object.keys(operations).find((key) => operations[key] === operation)
  if (!mode) throw Error('请选择一个有效的发布操作。')
  const pre = validateVersion(version)[3] !== Infinity
  if (mode === 'preview' && !pre) throw Error('发布预览版必须使用 X.Y.Z-preview.N。')
  if (['stable', 'resume'].includes(mode) && pre)
    throw Error('正式版必须使用 X.Y.Z，不能提升预览包。')
  const publish = mode === 'stable' || mode === 'preview'
  const plan = {
    mode,
    build: mode === 'dry' || publish,
    publish,
    formal: mode === 'stable' || mode === 'resume',
    tag: pre ? 'preview' : 'next',
    promote: '',
    previousLatest: '',
    previousTarget: '',
  }
  if (mode === 'dry') return plan
  if (data?.name !== packageName) throw Error('npm 包名不一致。')
  const { latest, preview, next } = data['dist-tags'] ?? {}
  if (!latest || data.versions?.[latest]?.version !== latest)
    throw Error('无法确认 npm 当前的 latest 标签。')
  validateVersion(latest)
  plan.previousLatest = latest
  const target = mode === 'preview' ? preview : next
  if (target !== undefined) {
    validateVersion(target)
    if (data.versions[target]?.version !== target) throw Error('无法确认 npm 目标标签对应的版本。')
    plan.previousTarget = target
  }
  if (publish && Object.hasOwn(data.versions, version))
    throw Error('npm 版本已存在。请检查发布记录，正式版可选恢复正式发布。')
  if (!publish && data.versions[version]?.version !== version)
    throw Error('指定版本不存在，不能恢复或同步 latest。')
  if (mode === 'sync') {
    if (version !== latest) throw Error('只能将 next 同步到当前 latest。')
    if (next && compareVersions(next, latest) > 0)
      throw Error('next 上有更高版本。请先核查待完成的正式发布。')
    return { ...plan, tag: 'latest', promote: next === version ? '' : 'next' }
  }
  if (mode === 'resume') {
    if (latest === version) return { ...plan, tag: 'latest' }
    if (next !== version) throw Error('该版本既不是 latest 也不是 next。')
    if (compareVersions(version, latest) < 0) throw Error('恢复操作不能回退 latest。')
  } else {
    if (compareVersions(version, latest) <= 0) throw Error('请选择比当前 latest 更高的版本。')
    if (pre && preview && compareVersions(version, preview) <= 0)
      throw Error('请选择更高的预览版本。')
    if (!pre && next && compareVersions(next, version) >= 0)
      throw Error('next 上已有相同或更高的版本。请核对后恢复该版本。')
  }
  return { ...plan, promote: pre ? '' : 'latest' }
}

export async function checkGates(repository, source, api) {
  for (const workflow of ['ci.yml', 'security.yml']) {
    const path = `repos/${repository}/actions/workflows/${workflow}/runs?branch=main&event=push&head_sha=${source}&per_page=1`
    const run = (await api(path)).workflow_runs?.[0]
    if (
      run?.head_sha !== source ||
      run.head_branch !== 'main' ||
      run.event !== 'push' ||
      run.status !== 'completed' ||
      run.conclusion !== 'success'
    )
      throw Error(`${workflow} 检查尚未通过，请先确认 main 上 ${source} 的运行结果。`)
  }
}

export async function readRegistry() {
  const response = await fetch(registryUrl, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw Error('npm 回读失败，HTTP ' + response.status)
  return response.json()
}

async function main(env) {
  const { RELEASE_OPERATION: operation, RELEASE_VERSION: version, GITHUB_REF: ref } = env
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw Error('必须手动运行发布工作流。')
  const plan = planRelease({
    operation,
    version,
    ref,
    data: operation === operations.dry ? null : await readRegistry(),
  })
  if (plan.mode === 'stable') {
    await checkGates(env.GITHUB_REPOSITORY, env.GITHUB_SHA, async (path) =>
      JSON.parse((await promisify(execFile)('gh', ['api', path])).stdout),
    )
  }
  await appendFile(
    env.GITHUB_OUTPUT,
    Object.entries(plan)
      .map(([key, value]) => key + '=' + value + '\n')
      .join(''),
  )
  await appendFile(
    env.GITHUB_STEP_SUMMARY,
    `### ${operation} · ${version}\n\n- 源码 ${env.GITHUB_SHA}\n` +
      (plan.mode === 'dry'
        ? '- 按仓库配置调用模型生成样稿，可能产生费用。只上传演练附件，不写入 npm、Release 或 README。\n'
        : `- 当前 latest 为 ${plan.previousLatest}。本次先核对 ${plan.tag}。${plan.promote ? '随后更新 ' + plan.promote + '。' : ''}\n`),
  )
  if (
    plan.mode === 'stable' &&
    plan.previousTarget &&
    compareVersions(plan.previousTarget, plan.previousLatest) > 0
  )
    await appendFile(
      env.GITHUB_STEP_SUMMARY,
      `- 本次更高版本将替代 next 上的 ${plan.previousTarget}，原包仍可按精确版本安装。\n`,
    )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.env)
