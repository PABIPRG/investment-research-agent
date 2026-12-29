import { execFile } from 'node:child_process'
import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { releaseBody, checkArtifact, reviewedChanges } from './create-github-release.mjs'
import { collectFacts } from './release-notes.mjs'
import { describeAttempt, readAttempts } from './release-model.mjs'
import { readmePaths, updateReadmes } from './release-readme.mjs'
import { packageName, validateVersion } from './release-plan.mjs'
import { createHash } from 'node:crypto'

const exec = promisify(execFile)
const run = async (bin, args) => (await exec(bin, args, { maxBuffer: 20 * 1024 * 1024 })).stdout

const requestStatus = {
  generated: '生成的摘要没有覆盖需要展示的产品变化',
  empty: '模型未返回可用文案',
  failed: '请求失败或回复未通过检查',
  disabled: '摘要功能已关闭',
  'not-public': '仓库非公开',
  'no-base': '找不到上一版',
  'no-eligible-pr': '没有通过筛选的公开 PR',
  'not-configured': '模型配置不可用',
  'invalid-guide': '产品背景、术语表或写作范例未通过检查',
  'facts-unavailable': '未能读取发布记录',
  offline: '本地离线演练',
  unknown: '未取得调用结果',
}

// This renderer never needs a credential. In Actions, the read-only job provides
// the public release base and the validated draft. Local runs stay offline.
export async function rehearsedNotes({
  version,
  repository,
  source,
  run,
  manual,
  evidence,
  serialized,
  modelStatus = 'offline',
  modelAttempts,
}) {
  let base
  if (evidence) {
    try {
      const proof = JSON.parse(evidence)
      if (
        proof.source === source &&
        (proof.previous === null || typeof proof.previous === 'string')
      )
        base = proof.previous
    } catch {
      /* Fall back to local tags without accepting the draft. */
    }
  }
  const tags =
    base === undefined
      ? (await run('git', ['tag', '--list', 'huohuo-dsh-v*'])).trim().split('\n')
      : base
        ? [base]
        : []
  const releases = tags.map((tag_name) => ({ tag_name, draft: false, prerelease: false }))
  const facts = await collectFacts({ source, version, releases, run, localManual: manual })
  if (typeof modelStatus !== 'string' || !Object.hasOwn(requestStatus, modelStatus))
    modelStatus = 'unknown'
  const modelCalled =
    modelStatus === 'unknown' ? null : ['generated', 'failed', 'empty'].includes(modelStatus)
  const draft = modelStatus === 'generated' ? serialized : null
  const reviewed = reviewedChanges(repository, facts, draft, evidence)
  return {
    ...reviewed,
    modelReviewIssue:
      modelStatus === 'generated' && !reviewed.modelUsed
        ? (reviewed.modelReviewIssue ??
          (draft ? requestStatus.generated : '构建步骤未收到已生成的文案'))
        : undefined,
    facts,
    baseSource: base === undefined ? 'local-tags' : 'github',
    modelCalled,
    modelStatus,
    modelAttempts: modelCalled === false ? [] : readAttempts(modelAttempts),
  }
}

function warning({ modelStatus, modelUsed, modelReviewIssue }) {
  if (
    modelUsed ||
    ![
      'generated',
      'failed',
      'empty',
      'not-configured',
      'invalid-guide',
      'unknown',
      'facts-unavailable',
    ].includes(modelStatus)
  )
    return null
  return (
    '本次演练未采用模型摘要。' +
    (modelReviewIssue ?? requestStatus[modelStatus]) +
    '，请核对备用文案再发布。'
  )
}

export function rehearsalSummary(result, { changes, highlight }) {
  const {
    coverage,
    entries,
    modelUsed,
    baseSource,
    previousTagEstimate,
    modelStatus,
    readmePreview,
  } = result
  const list = (prs) => prs.map((n) => '#' + n).join('、')
  const base = previousTagEstimate?.replace(/^huohuo-dsh-v/, '')
  const source = baseSource === 'github' ? 'GitHub 发布记录' : '本地标签估算'
  const alert = warning(result)
  return [
    '## 演练结果',
    '',
    ...(alert ? ['> [!WARNING]', '> **' + alert + '**', ''] : []),
    base
      ? `从 ${base} 到本次构建，共合入 ${entries} 项改动（${source}）。`
      : '未找到可供对比的上一版。',
    '本次未发布。完整样稿在演练附件的 `preview/` 目录里。',
    '',
    ...(alert ? [] : [modelUsed ? '- 已采用模型摘要。' : '- ' + requestStatus[modelStatus] + '。']),
    ...(result.modelAttempts ?? []).map((a, i) => '- ' + describeAttempt(a, i)),
    ...(coverage.manual.length ? ['- ' + list(coverage.manual) + ' 保留手写文案。'] : []),
    ...(coverage.model.length ? ['- ' + list(coverage.model) + ' 的正文由模型生成。'] : []),
    ...(coverage.fallback.length ? ['- ' + list(coverage.fallback) + ' 已按合入记录补齐。'] : []),
    '',
    ...(readmePreview && highlight ? ['### 首页预览', '', highlight.zh, '', highlight.en, ''] : []),
    '## Release 正文预览',
    '',
    changes.split('<details>')[0].trim(),
    '',
  ].join('\n')
}

export async function rehearse({
  reportPath,
  output,
  repository = 'PABIPRG/investment-research-agent',
  asOf = new Date().toISOString(),
  evidence,
  serialized,
  modelStatus,
  modelAttempts,
  summaryPath,
}) {
  if (!output || !reportPath) throw Error('请提供本次打包报告和演练输出目录。')
  const { name, version, tarball, sha256 } = JSON.parse(await readFile(reportPath, 'utf8'))
  validateVersion(version)
  if (name !== packageName || !/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw Error('演练包或仓库名称错误。')
  const bytes = await readFile(tarball)
  const manifest = JSON.parse(await run('tar', ['-xOzf', tarball, 'package/package.json']))
  const metadata = {
    name,
    version,
    dist: { integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') },
  }
  const preview = version.includes('-')
  if (manifest.publishConfig?.tag !== (preview ? 'preview' : 'next'))
    throw Error('演练包与预期发布渠道不符。')
  const artifact = checkArtifact({
    bytes,
    version,
    manifest,
    metadata,
    sums: sha256 + '  ' + basename(tarball),
  })
  const source = (await run('git', ['rev-parse', 'HEAD'])).trim()
  const notes = await rehearsedNotes({
    source,
    version,
    repository,
    run,
    evidence,
    serialized,
    modelStatus,
    modelAttempts,
    manual: await readFile('docs/releases/current.md', 'utf8'),
  })
  const { facts, changes, highlight, coverage, modelCalled, modelUsed, baseSource } = notes
  const body = releaseBody({
    version,
    ...artifact,
    source,
    manifest,
    repository,
    changes,
    dryRun: true,
  })
  await mkdir(output, { recursive: true })
  const write = (name, content) => writeFile(join(output, name), content, { flag: 'wx' })
  await write('release-notes.md', body)
  if (!preview) {
    const files = {}
    for (const name of readmePaths) files[name] = await readFile(name, 'utf8')
    const updated = updateReadmes(files, { repository, version, highlight, publishedAt: asOf })
    for (const name of readmePaths) await write(name, updated[name])
  }
  const result = {
    version,
    source,
    previousTagEstimate: facts.previous,
    baseSource,
    entries: facts.history.length,
    ...artifact,
    readmePreview: !preview,
    asOf,
    published: false,
    modelCalled,
    modelUsed,
    modelStatus: notes.modelStatus,
    modelReviewIssue: notes.modelReviewIssue,
    modelAttempts: notes.modelAttempts,
    coverage,
  }
  await write('release-preview.json', JSON.stringify(result, null, 2) + '\n')
  if (summaryPath) {
    await appendFile(summaryPath, rehearsalSummary(result, notes))
    // The request step already annotates failed, empty and unconfigured requests.
    const alert = warning(result)
    if (alert && ['generated', 'unknown', 'facts-unavailable'].includes(result.modelStatus))
      console.warn('::warning title=请核对演练文案::' + alert)
  }
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(
    await rehearse({
      reportPath: process.argv[2],
      output: process.argv[3],
      repository: process.env.GITHUB_REPOSITORY,
      evidence: process.env.RELEASE_EVIDENCE,
      serialized: process.env.RELEASE_DRAFT,
      modelStatus: process.env.RELEASE_MODEL_STATUS,
      modelAttempts: process.env.RELEASE_MODEL_ATTEMPTS,
      summaryPath: process.env.GITHUB_STEP_SUMMARY,
    }),
  )
}
