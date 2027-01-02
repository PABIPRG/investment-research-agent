import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, appendFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

import { packageName, validateVersion, readRegistry, checkGates } from './release-plan.mjs'
import { collectFacts, modelEvidence, publicFacts, renderChanges, validateDraft } from './release-notes.mjs'
import { DraftError } from './release-model.mjs'
export { packageName, validateVersion }

const execute = promisify(execFile)
const digest = (bytes, algorithm, encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding)
export function checkArtifact({ bytes, sums, version, metadata, manifest }) {
  validateVersion(version)
  const match = /^([a-f0-9]{64})  (pab-iprg-huohuo-dsh-[0-9a-z.-]+\.tgz)\n?$/.exec(sums)
  if (!match || match[1] !== digest(bytes, 'sha256')) throw Error('构建产物的 SHA256SUMS 不匹配。')
  if (match[2] !== `pab-iprg-huohuo-dsh-${version}-${match[1].slice(0,12)}.tgz`) throw Error('安装包文件名与版本或摘要不符。')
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
export function releaseBody({ version, filename, sha256, source, repository, runId, manifest, changes, dryRun = false }) {
  validateVersion(version)
  const preview = version.includes('-')
  const setup = manifest.bin?.['huohuo-dsh'] === 'setup.js'
  const dsh = manifest.engines?.dsh === '*'
    ? '不限版本号，需提供火火所用的接口'
    : tableText(manifest.engines?.dsh ?? '见包内 engines')
  const spec = `${packageName}@${version}`
  const migrate = setup && manifest.huohuo?.profileMigration === 1
    ? `**原来用 \`dsh web\` 启动火火的用户**，如需保留旧记录，请先看[迁移说明](https://github.com/${repository}/blob/${source}/docs/老用户切换指南.md)。保留旧插件，停止使用同一数据目录的 DSH 进程，再运行 \`npx ${spec} migrate\`。确认后会先备份，再迁移和校验。目标已有记录时会停止。\n\n`
    : ''
  const install = setup ? `npx ${spec} setup\ndsh huohuo` : `dsh plugin --profile web add ${spec}\ndsh web`
  const updateCommand = manifest.huohuo?.profileUpdate === 1
    ? `npx ${spec} update`
    : `dsh plugin --profile huohuo add ${spec}`
  const update = setup
    ? `**已经用 \`dsh huohuo\` 启动火火**，请先备份数据，留好上一版安装包。在原终端按 Ctrl+C 停止火火，更新成功后再启动。\n\n\`\`\`sh\n${updateCommand}\ndsh huohuo\n\`\`\`\n\n${migrate}首次安装用 \`setup\`，保留旧安装，不迁移旧记录。仍在旧 Profile 更新时，用 \`dsh plugin --profile web add ${spec}\`，然后运行 \`dsh web\`。\n\n`
    : ''
  const state = dryRun
    ? '> 发布演练。本次没有上传 npm 包、创建 GitHub Release 或提交 README 更新。'+(preview?'预览版只更新 preview。':'')
    : preview ? '本版发布时设为 npm 默认安装版，版本号保留 preview。'
      : `[npm · ${spec}](https://www.npmjs.com/package/${packageName}/v/${version}) · 发布时已设为默认安装版（latest）`
  return `# 火火 ${version}

${state}

## 本次更新

${changes || '本次提交没有单独的更新摘要，详见源码记录。'}

## 安装与升级

请先安装 DSH 和 pnpm。Node.js 版本需同时符合 DSH 和火火的要求。

${update}**首次安装**

\`\`\`sh
${install}
\`\`\`

启动后，从终端打印的完整登录地址进入火火。模型在 DSH 的设置里配置。

<details>
<summary>下载文件、适用环境与校验值</summary>

| 文件 | 适用环境 | 架构 | 获取方式 | 用途与限制 |
| --- | --- | --- | --- | --- |
| \`${spec}\` | DSH ${dsh}，Node.js ${tableText(manifest.engines?.node ?? '见包内 engines')} | JS 插件，Python 依赖按平台准备 | ${dryRun?'待发布':'npm'} | 需安装 DSH，不是独立桌面程序 |
| \`${filename}\` | 与 npm 插件相同 | 同上 | ${dryRun?'本次构建':'Release 附件'} | 可通过 dsh plugin add 安装 |
| \`SHA256SUMS\` | 支持 SHA-256 校验 | 不限 | ${dryRun?'本次构建':'Release 附件'} | 校验安装包完整性，不提供代码签名 |
| Source code ZIP / tar.gz | 开发环境 | 按构建平台 | GitHub 源码包 | 需要自行构建 |

- [源码 ${source}](https://github.com/${repository}/commit/${source})${runId ? ` · [原始构建](https://github.com/${repository}/actions/runs/${runId})` : ''}
- SHA-256 为 \`${sha256}\`。
- ${dryRun?'本次仅核对本地构建。':'已核对 npm 精确版本、标签和公开下载，Release 安装包与 npm 原包的 SHA-512 一致。'}这些检查不代表新的各平台原生安装、真实模型、通知或线上业务验收。

</details>

**数据与回退**　业务记录在当前 DSH Profile 的 huohuo-data 里。在同一 Profile 重装会保留数据。回退前请核对旧版能否读取当前数据库。遇到不兼容的迁移，请保留原数据和备份。旧独立程序的 ~/.huohuo 不会自动迁移。服务器需要管理员自行更新。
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
async function publicMetadata(version, tag = 'latest') {
  const data = await readRegistry()
  if (data.name !== packageName || data['dist-tags']?.[tag] !== version) throw Error('npm 标签已改变，停止处理过时的发布。')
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
    await io.beforePublish?.()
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

async function releasesFor(repository, run) {
  return JSON.parse(await run('gh', ['api','--paginate','--slurp',`repos/${repository}/releases?per_page=100`])).flat()
}

async function prepareSummary(env, run) {
  const { GITHUB_REPOSITORY: repository, RELEASE_SOURCE: source, RELEASE_VERSION: version } = env
  const releases = await releasesFor(repository, run)
  // Never regenerate existing release wording during recovery.
  if (env.RELEASE_MODE === 'formal' && releases.some(r => r.tag_name === 'huohuo-dsh-v'+version)) return
  const facts = await collectFacts({source,version,releases,run})
  const disabled = env.RELEASE_AI_ENABLED !== 'true' ? 'disabled'
    : env.REPOSITORY_VISIBILITY !== 'public' ? 'not-public'
    : !facts.previous ? 'no-base' : facts.guide?.invalid ? 'invalid-guide' : null
  if (disabled === 'invalid-guide')
    console.warn('::warning title=已跳过模型摘要::请检查发布文案的产品背景、术语表和写作范例。')
  const verified = disabled ? {source,previous:facts.previous,history:[]} :
    await publicFacts(facts, repository, async number => JSON.parse(await run('gh', [
      'api',`repos/${repository}/pulls/${number}`,'--jq',
      '{title, body, merged, base: .base.repo.full_name, ref: .base.ref, private: .base.repo.private, sha: .merge_commit_sha}',
    ])))
  const status = disabled ?? (verified.history.length ? 'ready' : 'no-eligible-pr')
  if (status === 'ready')
    await writeFile(join(env.RUNNER_TEMP,'release-facts.json'),JSON.stringify(verified),{mode:0o600,flag:'wx'})
  await appendFile(env.GITHUB_OUTPUT,'status='+status+'\nevidence='+JSON.stringify(modelEvidence(verified))+'\n')
  if (env.GITHUB_STEP_SUMMARY)
    await appendFile(env.GITHUB_STEP_SUMMARY,`本次合入 ${facts.history.length} 项，其中 ${verified.history.length} 项通过模型输入筛选。\n`)
}

export function reviewedChanges(repository,facts,serialized,evidence) {
  let draft = null
  if (serialized) {
    try {
      const packet = JSON.parse(serialized), proof = JSON.parse(evidence)
      if (packet.source !== facts.source || packet.previous !== facts.previous) throw new DraftError('range')
      draft = validateDraft(facts,packet,proof)
    } catch (error) {
      // Parser exceptions can contain the input. Only our own fixed validation messages are public.
      const modelReviewIssue = error instanceof DraftError ? error.message : '生成的文案或来源记录不完整'
      console.warn(modelReviewIssue + '，保留本版已核实的记录。')
      return { ...renderChanges(repository,facts,null), modelReviewIssue }
    }
  }
  return renderChanges(repository,facts,draft)
}

export async function main(env = process.env, stage = 'publish', read = command) {
  const version = env.RELEASE_VERSION, repository = env.GITHUB_REPOSITORY, runId = env.GITHUB_RUN_ID
  const dry = env.RELEASE_DRY_RUN === 'true'
  validateVersion(version)
  if (env.GITHUB_REF !== 'refs/heads/main' || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !/^\d+$/.test(runId ?? ''))
    throw Error('仅允许从 main 运行发布流程。')
  const formal = env.RELEASE_MODE === 'formal' && !version.includes('-')
  if (stage === 'facts') {
    const rehearsal = env.RELEASE_MODE === 'dry' && env.RELEASE_SOURCE === env.GITHUB_SHA
    if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || (!formal && !rehearsal) || !/^[a-f0-9]{40}$/.test(env.RELEASE_SOURCE ?? ''))
      throw Error('只能为主线演练或已核对的正式版本提取公开变更。')
    return prepareSummary(env, read)
  }
  if (!['check-source','publish'].includes(stage) || env.RELEASE_MODE === 'dry' ||
      (!dry && (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !formal)))
    throw Error('仅允许 main 的正式发布流程创建 Release。')
  const root = await mkdtemp(join(tmpdir(), 'huohuo-github-release-'))
  try {
    const checking = stage === 'check-source'
    const tag = checking && env.VERIFY_TAGS === 'next' ? 'next' : 'latest'
    const metadata = await publicMetadata(version,tag)
    const origin = checking ? undefined : env.ORIGINAL_RUN
    if (origin && !/^\d+$/.test(origin)) throw Error('构建编号无效。')
    const artifact = await originalArtifact({ version, repository, runId:origin || runId,
      publishedThisRun:Boolean(origin) || env.PUBLISHED_THIS_RUN === 'true', root, metadata })
    if ((!dry && (artifact.sha256 !== env.EXPECTED_SHA256 || artifact.manifest.publishConfig?.tag !== 'next')) ||
        (checking && env.PUBLISHED_THIS_RUN === 'true' && artifact.source !== env.GITHUB_SHA) ||
        (env.RELEASE_SOURCE && artifact.source !== env.RELEASE_SOURCE))
      throw Error('原始安装包或源码与验包结果不一致。')
    console.log(`原始安装包已验证，源码提交：${artifact.source}。`)
    if (checking) {
      await command('git',['merge-base','--is-ancestor',artifact.source,env.GITHUB_SHA])
      const tagged = await tagCommit(repository, 'huohuo-dsh-v'+version)
      if (tagged && tagged !== artifact.source) throw Error('已有版本标签指向其他源码，不能切换默认版本。')
      if (tag === 'next') await checkGates(repository,artifact.source,api)
      await appendFile(env.GITHUB_OUTPUT,`source=${artifact.source}\noriginalRun=${artifact.runId}\n`)
      return
    }
    if (!dry && (!origin || !env.RELEASE_SOURCE || !env.EXPECTED_SHA256))
      throw Error('缺少原始构建、源码或验包记录。')
    const releaseTag = `huohuo-dsh-v${version}`
    const facts = await collectFacts({source:artifact.source,version,releases:await releasesFor(repository,command),run:command})
    const {changes} = reviewedChanges(repository,facts,env.RELEASE_DRAFT,env.RELEASE_EVIDENCE)
    const body = releaseBody({ version, ...artifact, repository, changes, dryRun:dry })
    const notesFile = join(root, 'release-notes.md')
    await writeFile(notesFile, body)
    await publicMetadata(version)
    if (dry) {
      if (!env.RELEASE_PREVIEW_DIR) throw Error('预览需要指定独立输出目录。')
      await mkdir(env.RELEASE_PREVIEW_DIR, { recursive: true, mode: 0o700 })
      await copyFile(notesFile, join(env.RELEASE_PREVIEW_DIR, 'release-notes.md'))
      await writeFile(join(env.RELEASE_PREVIEW_DIR, 'release-preview.json'), JSON.stringify({ version, tag:releaseTag,
        source:artifact.source, originalRun:artifact.runId, filename:artifact.filename, sha256:artifact.sha256, published:false },null,2))
      return
    }
    const io = releaseIO()
    io.beforePublish = async () => {
      if ((await publicMetadata(version)).dist?.integrity !== metadata.dist.integrity)
        throw Error('公开安装包的摘要发生变化，停止发布。')
    }
    const url = await ensureRelease({ repository, tag:releaseTag, source:artifact.source, title:`火火 ${version}`, notesFile,
      files:[artifact.file,join(artifact.directory,'SHA256SUMS')] }, io)
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `\n### GitHub Release 已就绪\n\n- [${version}](${url})\n- 原始源码：${artifact.source}\n- 附件与 npm 原包一致。未执行服务器部署。\n`)
    console.log(`GitHub Release 已就绪：${url}`)
  } finally { await rm(root, { recursive: true, force: true }) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.env,process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1 })
}
