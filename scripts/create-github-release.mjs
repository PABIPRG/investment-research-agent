import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, appendFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const execute = promisify(execFile)
export const packageName = '@pab-iprg/huohuo-dsh'
export function validateVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-preview\.(0|[1-9]\d*)$/.test(version)) throw Error('版本必须使用 X.Y.Z-preview.N 格式。')
}
const digest = (bytes, algorithm, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
export function checkArtifact({ bytes, sums, version, metadata, manifest }) {
  validateVersion(version)
  const match = /^([a-f0-9]{64})  (pab-iprg-huohuo-dsh-[0-9a-z.-]+\.tgz)\n?$/.exec(sums)
  if (!match || match[1] !== digest(bytes, 'sha256')) throw Error('构建产物的 SHA256SUMS 不匹配。')
  if (manifest.name !== packageName || manifest.version !== version || metadata.name !== packageName || metadata.version !== version) throw Error('构建产物与 npm 包身份不一致。')
  if (metadata.dist?.integrity !== `sha512-${digest(bytes, 'sha512', 'base64')}`) throw Error('构建产物与 npm 原包摘要不一致。')
  return { filename: match[2], sha256: match[1] }
}
export function checkSource(run, repository) {
  if (run.event !== 'workflow_dispatch' || run.head_branch !== 'main' || run.path !== '.github/workflows/publish-npm.yml' ||
      run.repository?.full_name !== repository || run.head_repository?.full_name !== repository || !/^[a-f0-9]{40}$/.test(run.head_sha))
    throw Error('无法确认原始发布工作流与源码提交。')
  return run.head_sha
}
const tableText = value => String(value).replaceAll('|', '&#124;').replaceAll('\n', ' ')
export function releaseBody({ version, filename, sha256, source, repository, runId, manifest, changes }) {
  // Promotion can point at an older artifact that predates the setup command.
  const setup = manifest.bin?.['huohuo-dsh'] === 'setup.js'
  const dsh = manifest.engines?.dsh === '*'
    ? '不限版本号，需提供火火所用的接口'
    : tableText(manifest.engines?.dsh ?? '见包内 engines')
  const migrate = setup && manifest.huohuo?.profileMigration === 1
    ? `**旧版用户**请先停止使用同一 DSH 数据目录的进程，保留旧插件，运行 \`npx ${packageName}@${version} migrate\` 并确认。程序会备份、迁移记录并恢复原生 Web。没有旧安装时直接退出，已有业务记录时不会覆盖目标。见[老用户切换指南](https://github.com/${repository}/blob/${source}/docs/老用户切换指南.md)。\n\n`
    : ''
  const install = setup
    ? `npx ${packageName}@${version} setup\ndsh huohuo --host 127.0.0.1`
    : `dsh plugin --profile web add ${packageName}@${version}\ndsh web`
  const update = setup
    ? `首次安装自动创建独立的 \`huohuo\` Profile。已有安装请先停止火火，再用 \`dsh plugin --profile huohuo add ${packageName}@${version}\` 更新。仍使用旧 \`web\` 安装时，将升级命令中的 Profile 名换成 \`web\`，再运行 \`dsh web\`。setup 保留旧安装，不迁移业务数据。\n\n`
    : ''
  return `# 火火 ${version} · 默认安装版

此版本已设为 npm 的默认安装版本（latest）。版本号保留 preview，不代表已转换为稳定版语义版本。

## 本次变更

${changes || '本次提交未提供单独的产品更新摘要；请查看下方源码提交及关联 PR。'}

## 安装与升级

${migrate}请先确认已安装兼容的 DSH 和 pnpm。以下为首次安装命令。

\`\`\`sh
${install}
\`\`\`

${update}打开当前 DSH 进程打印的完整认证地址。模型在 DSH 设置中配置。

## 下载产物与适用环境

| 产物 | 适用环境 | 架构 | 交付形式 | 用途与限制 |
| --- | --- | --- | --- | --- |
| \`${packageName}@${version}\` | DSH ${dsh}，Node ${tableText(manifest.engines?.node ?? '见包内 engines')} | JS 插件；Python 依赖按平台准备 | npm latest | 需要 DSH 宿主，不是独立桌面程序 |
| \`${filename}\` | 与 npm 插件相同 | 同上 | 本 Release 附件 | 与 npm 原包 SHA-512 一致，可通过 dsh plugin add 安装 |
| \`SHA256SUMS\` | 不限 | 不限 | 本 Release 附件 | 校验 tgz，非代码签名或公证 |
| Source code ZIP / tar.gz | 开发环境 | 不适用 | GitHub 自动源码包 | 不是预构建插件 |

## 数据与升级边界

业务数据保存在当前 DSH Profile 的 huohuo-data。升级前保留备份及兼容的旧包；同一 Profile 重装保留数据。数据库版本不兼容时会拒绝启动，不自动用旧数据覆盖。旧独立产品的 ~/.huohuo 不会自动迁移。服务器批量更新仍需由管理员执行，不由本 Release 自动部署。

## 来源与验证

- 源码提交：[${source}](https://github.com/${repository}/commit/${source})。
- 原始构建：[Actions #${runId}](https://github.com/${repository}/actions/runs/${runId})。
- 本次流程已验证 npm 精确版本、所选标签及公开包下载；Release 附件再次与 npm 精确版本摘要核对。
- SHA-256：\`${sha256}\`。
- 这些自动检查不代表新的各平台原生安装、真实模型、通知或线上业务验收；对应范围请查看该源码提交中的验证记录。
`
}

async function command(bin, args, options = {}) {
  return (await execute(bin, args, { maxBuffer: 20 * 1024 * 1024, timeout: 120_000, ...options })).stdout
}
async function api(path, optional = false) {
  try { return JSON.parse(await command('gh', ['api', path])) }
  catch (error) { if (optional && /HTTP 404/.test(error.stderr ?? '')) return undefined; throw error }
}
async function tagCommit(repository, tag) {
  let object = (await api(`repos/${repository}/git/ref/tags/${tag}`, true))?.object
  for (let i = 0; object?.type === 'tag' && i < 5; i++) object = (await api(`repos/${repository}/git/tags/${object.sha}`)).object
  if (object && object.type !== 'commit') throw Error('Release 标签没有指向可确认的源码提交。')
  return object?.sha
}
async function publicMetadata(version) {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, { cache: 'no-store', signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw Error(`npm 回读失败：HTTP ${response.status}`)
  const data = await response.json()
  if (data['dist-tags']?.latest !== version) throw Error('npm latest 已改变，停止创建过时的默认版本 Release。')
  return data.versions?.[version] ?? {}
}
async function originalArtifact({ version, repository, runId, publishedThisRun, root, metadata }) {
  const name = `huohuo-npm-${version}`
  let artifacts
  if (publishedThisRun) artifacts = (await api(`repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`)).artifacts
  else {
    const pages = JSON.parse(await command('gh', ['api', '--paginate', '--slurp', `repos/${repository}/actions/artifacts?name=${name}&per_page=100`]))
    artifacts = pages.flatMap(page => page.artifacts)
  }
  for (const artifact of artifacts.filter(item => item.name === name && !item.expired)) {
    const originId = publishedThisRun ? runId : artifact.workflow_run?.id
    if (!originId) continue
    const run = await api(`repos/${repository}/actions/runs/${originId}`)
    const source = checkSource(run, repository)
    const directory = await mkdtemp(join(root, 'artifact-'))
    await command('gh', ['run', 'download', String(originId), '--repo', repository, '--name', name, '--dir', directory])
    const sums = await readFile(join(directory, 'SHA256SUMS'), 'utf8')
    const match = /^([a-f0-9]{64})  (pab-iprg-huohuo-dsh-[0-9a-z.-]+\.tgz)\n?$/.exec(sums)
    if (!match) throw Error('发布产物的校验清单格式无效。')
    const file = join(directory, match[2]), bytes = await readFile(file)
    // A previous pack-only run can use the same version. Only the bytes actually on npm qualify.
    if (metadata.dist?.integrity !== `sha512-${digest(bytes, 'sha512', 'base64')}`) continue
    const manifest = JSON.parse(await command('tar', ['-xOzf', file, 'package/package.json']))
    const checked = checkArtifact({ bytes, sums, version, metadata, manifest })
    return { ...checked, source, runId: originId, manifest, directory, file, sums }
  }
  throw Error('未找到与 npm 原包一致的 Actions 构建产物。可能已过保留期；请恢复原始产物与提交证明，不要重发同一 npm 版本。')
}

const httpStatus = error => Number(/HTTP (\d{3})/.exec(error.stderr ?? '')?.[1])
const transient = error => [408, 429, 500, 502, 503, 504].includes(httpStatus(error)) ||
  ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(error.code) || error.killed === true ||
  (!httpStatus(error) && /error connecting to|connection reset|i\/o timeout|TLS handshake timeout|unexpected EOF|context deadline exceeded/i.test(error.stderr ?? ''))
async function readWithRetry(label, read, io) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    let reason = '状态尚未可见'
    try {
      const result = await read()
      if (result !== undefined) return result
    } catch (error) {
      if (httpStatus(error) !== 404 && !transient(error)) throw error
      reason = httpStatus(error) ? `HTTP ${httpStatus(error)}` : '暂时读取失败'
    }
    if (attempt === 4) throw Error(`${label}：${reason}；4 次读取后停止，请核对现有草稿后恢复，不要重发 npm。`)
    io.log?.(`${label}：${reason}，读取重试 ${attempt}/3。`)
    await (io.sleep ?? sleep)(attempt * 1000)
  }
}
function checkRelease(release, tag, source, id = release?.id) {
  if (!release || !Number.isSafeInteger(id) || id <= 0 || release.id !== id || release.tag_name !== tag ||
      typeof release.draft !== 'boolean') throw Error('Release 身份不匹配，已停止。')
  if (release.draft && release.target_commitish !== source) throw Error('已有草稿的目标提交不同，已停止。')
  if (!release.draft && release.prerelease !== false) throw Error('已有 Release 不是默认安装版，已停止。')
  return release
}
export async function ensureRelease({ repository, tag, source, title, notesFile, files }, io) {
  const currentTag = await io.tagCommit(repository, tag)
  if (currentTag && currentTag !== source) throw Error('已有标签指向其他源码，已停止；不会覆盖标签。')
  let existing = await io.findRelease(repository, tag)
  if (!existing) {
    try {
      // Keep the POST response: a freshly created draft need not appear in the list yet.
      existing = await io.createDraft({ repository, tag, source, title, notesFile })
    } catch (error) {
      if (!transient(error) && httpStatus(error) !== 422) throw error
      // The write may have succeeded. Reconcile; never automatically repeat the POST.
      existing = await readWithRetry(`${tag} 创建结果未知`, () => io.findRelease(repository, tag), io)
    }
  }
  checkRelease(existing, tag, source)
  const id = existing.id
  io.log?.(`已定位 Release ${id}，标签 ${tag}，源码 ${source}。`)
  try {
    existing = await readWithRetry(`Release ${id} 读取`, async () =>
      checkRelease(await io.getRelease(repository, id), tag, source, id), io)
    const latestTag = await io.tagCommit(repository, tag)
    if ((latestTag && latestTag !== source) || (!existing.draft && latestTag !== source))
      throw Error('已有标签指向其他源码或缺失，已停止；不会覆盖标签。')
    await io.ensureAssets(repository, existing, files)
    if (existing.draft) await io.publish(repository, id)
    else await io.markLatest(repository, id)
    const result = await readWithRetry(`Release ${id} 最终回读`, async () => {
      const release = checkRelease(await io.getRelease(repository, id), tag, source, id)
      const commit = await io.tagCommit(repository, tag)
      if (commit && commit !== source) throw Error('Release 标签指向其他源码，已停止。')
      if (!release.draft && commit === source) return release
    }, io)
    return result.html_url
  } catch (error) {
    throw new Error(`Release ${id}（${tag}）：${error.message}`, { cause: error })
  }
}

// Injectable command boundary lets tests exercise the actual REST/CLI adapter offline.
export function releaseIO(run = command) {
  const json = async (...args) => JSON.parse(await run('gh', ['api', ...args]))
  const io = {
    tagCommit,
    log: message => console.log(message),
    findRelease: async (repo, tag) => {
      const matches = (await json('--paginate', '--slurp', `repos/${repo}/releases?per_page=100`))
        .flat().filter(release => release.tag_name === tag)
      if (matches.length > 1) throw Error('同一标签存在多个 Release，请人工核对；不会自动选择或删除。')
      return matches[0]
    },
    getRelease: (repo, id) => json(`repos/${repo}/releases/${id}`),
    createDraft: ({ repository: repo, tag, source, title, notesFile }) => json(`repos/${repo}/releases`,
      '--method', 'POST', '-f', `tag_name=${tag}`, '-f', `target_commitish=${source}`,
      '-f', `name=${title}`, '-F', 'draft=true', '-F', `body=@${notesFile}`),
    ensureAssets: async (repo, release, files) => {
      const assets = (await json('--paginate', '--slurp', `repos/${repo}/releases/${release.id}/assets?per_page=100`)).flat()
      for (const file of files) {
        const name = basename(file), bytes = await readFile(file)
        const matches = assets.filter(item => item.name === name)
        if (matches.length > 1) throw Error(`附件 ${name} 重复，已停止。`)
        let asset = matches[0]
        if (!asset) {
          if (!release.draft) throw Error('已公开 Release 缺少附件，请人工核对；不会改写已发布内容。')
          // Do not retry uploads blindly. A later run verifies an existing upload byte for byte.
          asset = await json(`https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
            '--method', 'POST', '-H', 'Content-Type: application/octet-stream', '--input', file)
        }
        if (!Number.isSafeInteger(asset.id) || asset.id <= 0 || asset.name !== name || asset.state !== 'uploaded')
          throw Error(`附件 ${name} 状态无效或未上传完成，请人工核对；不会覆盖或删除。`)
        const downloaded = await readWithRetry(`Release ${release.id} 附件 ${name} 回读`, () =>
          run('gh', ['api', `repos/${repo}/releases/assets/${asset.id}`, '-H', 'Accept: application/octet-stream'], { encoding: 'buffer' }), io)
        if (!bytes.equals(Buffer.from(downloaded))) throw Error(`已有 Release 附件 ${name} 内容不同，不会覆盖。`)
      }
    },
    markLatest: (repo, id) => json(`repos/${repo}/releases/${id}`, '--method', 'PATCH', '-f', 'make_latest=true'),
    publish: (repo, id) => json(`repos/${repo}/releases/${id}`, '--method', 'PATCH',
      '-F', 'draft=false', '-F', 'prerelease=false', '-f', 'make_latest=true'),
  }
  return io
}

export async function main(env = process.env) {
  const version = env.RELEASE_VERSION, repository = env.GITHUB_REPOSITORY, runId = env.GITHUB_RUN_ID
  validateVersion(version)
  if (env.GITHUB_REF !== 'refs/heads/main' || env.PROMOTE_LATEST !== 'true' || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^\d+$/.test(runId ?? ''))
    throw Error('仅允许 main 的 latest 提升流程创建 Release。')
  const root = await mkdtemp(join(tmpdir(), 'huohuo-github-release-'))
  try {
    console.log(`正在核对 npm 默认版本 ${version} 与原始 Actions 产物。`)
    const metadata = await publicMetadata(version)
    const artifact = await originalArtifact({ version, repository, runId, publishedThisRun: env.PUBLISHED_THIS_RUN === 'true', root, metadata })
    console.log(`原始安装包已验证，源码提交：${artifact.source}。`)
    const tag = `huohuo-dsh-v${version}`
    const releases = JSON.parse(await command('gh', ['api', '--paginate', '--slurp', `repos/${repository}/releases?per_page=100`])).flat()
    let previous
    for (const release of releases) {
      if (release.draft || release.tag_name === tag || !/^huohuo-dsh-v\d+\.\d+\.\d+-preview\.\d+$/.test(release.tag_name)) continue
      try {
        await command('git', ['merge-base', '--is-ancestor', `refs/tags/${release.tag_name}`, artifact.source])
        previous = release.tag_name; break
      } catch (error) { if (error.code !== 1 && error.code !== 128) throw error }
    }
    // Summaries are maintained with source; historical packages use their actual commit range.
    let highlights = ''
    const notePath = 'docs/releases/current.md'
    const tracked = (await command('git', ['ls-tree', '--name-only', artifact.source, '--', notePath])).trim()
    if (tracked) highlights = await command('git', ['show', `${artifact.source}:${notePath}`])
    const range = previous ? `${previous}..${artifact.source}` : artifact.source
    const commits = await command('git', ['log', '--first-parent', '--max-count=60', '--format=- %s (%h)', range])
    const changes = [highlights.trim(), previous ? `### 自 ${previous} 以来的提交\n\n${commits}` : `### 源码提交记录（最多 60 条）\n\n${commits}`].filter(Boolean).join('\n\n')
    const body = releaseBody({ version, ...artifact, repository, changes })
    const notesFile = join(root, 'release-notes.md')
    await writeFile(notesFile, body)
    await publicMetadata(version)
    if (env.RELEASE_DRY_RUN === 'true') {
      if (!env.RELEASE_PREVIEW_DIR) throw Error('预览需要指定独立输出目录。')
      await mkdir(env.RELEASE_PREVIEW_DIR, { recursive: true, mode: 0o700 })
      await copyFile(notesFile, join(env.RELEASE_PREVIEW_DIR, 'release-notes.md'))
      await writeFile(join(env.RELEASE_PREVIEW_DIR, 'release-preview.json'), JSON.stringify({ version, tag, source: artifact.source, originalRun: artifact.runId, filename: artifact.filename, sha256: artifact.sha256, published: false }, null, 2))
      console.log('Release 预览已生成；未创建标签、Release 或上传附件。')
      return
    }
    const io = releaseIO()
    const url = await ensureRelease({ repository, tag, source: artifact.source, title: `火火 ${version} · 默认安装版`, notesFile,
      files: [artifact.file, join(artifact.directory, 'SHA256SUMS')] }, io)
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `\n### GitHub Release 已就绪\n\n- [${version}](${url})\n- 原始源码：${artifact.source}\n- 附件与 npm 原包一致；未执行服务器部署。\n`)
    console.log(`GitHub Release 已就绪：${url}`)
  } finally { await rm(root, { recursive: true, force: true }) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => { console.error(error.message); process.exitCode = 1 })
