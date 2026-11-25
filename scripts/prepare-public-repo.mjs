// 从已通过白名单与脱敏校验的 handoff 导出生成仅含单一根提交、零历史记录的公开 Git 仓库。
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { assertPristineExport } from './export-handoff-guard.mjs'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const sourceDir = resolve(process.argv[2] ?? join(root, 'artifacts/handoff/investment-research-agent'))
const outputBase = resolve(process.argv[3] ?? join(root, 'artifacts/public-repo'))
const repoDir = join(outputBase, 'investment-research-agent')
const authorName = process.env.HUOHUO_PUBLIC_GIT_NAME || 'Huohuo Maintainers'
const authorEmail = process.env.HUOHUO_PUBLIC_GIT_EMAIL || 'opensource@pab-iprg.users.noreply.github.com'
const commitMessage = process.env.HUOHUO_PUBLIC_COMMIT_MESSAGE || 'Initial public source release'

await assertPristineExport(sourceDir)
await rm(repoDir, { recursive: true, force: true })
await mkdir(outputBase, { recursive: true })
await cp(sourceDir, repoDir, { recursive: true })

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: authorName,
  GIT_AUTHOR_EMAIL: authorEmail,
  GIT_COMMITTER_NAME: authorName,
  GIT_COMMITTER_EMAIL: authorEmail,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

await run('git', ['init', '-b', 'main'], { cwd: repoDir, env: gitEnv })
await run('git', ['config', 'user.name', authorName], { cwd: repoDir, env: gitEnv })
await run('git', ['config', 'user.email', authorEmail], { cwd: repoDir, env: gitEnv })
await run('git', ['add', '-A'], { cwd: repoDir, env: gitEnv })
await run('git', ['commit', '--no-gpg-sign', '-m', commitMessage], { cwd: repoDir, env: gitEnv })

const { stdout: countOut } = await run('git', ['rev-list', '--count', 'HEAD'], { cwd: repoDir, env: gitEnv })
const commitCount = Number(countOut.trim())
if (commitCount !== 1) throw new Error(`公开仓库必须仅有 1 个根提交，实际为 ${commitCount}`)

const { stdout: headSha } = await run('git', ['rev-parse', 'HEAD'], { cwd: repoDir, env: gitEnv })
const { stdout: logCheck } = await run('git', ['log', '--format=%H %an <%ae> %s'], { cwd: repoDir, env: gitEnv })
const { stdout: trackedOut } = await run('git', ['ls-files'], { cwd: repoDir, env: gitEnv })
const trackedFiles = trackedOut.trim().split('\n').filter(Boolean)

const leakPattern = /\/Users\/[^/\s"'`]+\/|\.codex[\\/]|xiexin|https?:\/\/(?:linear\.app|chatgpt\.com\/space)|08905897-5bb3|01a1679c-bbe8/i
for (const file of trackedFiles) {
  if (file === 'scripts/export-handoff.mjs' || file === 'scripts/prepare-public-repo.mjs') continue
  if (!/\.(?:md|ts|tsx|mjs|py|json|yml|mmd|svg)$/i.test(file)) continue
  const text = await readFile(join(repoDir, file), 'utf8')
  if (leakPattern.test(text)) throw new Error(`单根公开仓发现未脱敏内容：${file}`)
}
if (/xiexin|163\.com/i.test(logCheck)) throw new Error('Git 提交者元数据包含个人标识')

const report = {
  repository_path: repoDir,
  branch: 'main',
  root_commit: headSha.trim(),
  commit_count: commitCount,
  author: `${authorName} <${authorEmail}>`,
  tracked_files: trackedFiles.length,
  history_isolated: true,
}
await writeFile(join(outputBase, 'public-repo-report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))
