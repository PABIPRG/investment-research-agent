import { execFile } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { releaseBody, checkArtifact } from './create-github-release.mjs'
import { collectFacts, renderChanges } from './release-notes.mjs'
import { readmePaths, updateReadmes } from './release-readme.mjs'
import { packageName, validateVersion } from './release-plan.mjs'
import { createHash } from 'node:crypto'

const exec = promisify(execFile)
const run = async (bin, args) => (await exec(bin, args, { maxBuffer: 20 * 1024 * 1024 })).stdout

// Purely local. The previous tag is an estimate until the live workflow can
// check GitHub's published release list and npm's public tarball.
export async function rehearse({
  reportPath,
  output,
  repository = 'PABIPRG/investment-research-agent',
  asOf = new Date().toISOString(),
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
  const releases = (await run('git', ['tag', '--list', 'huohuo-dsh-v*']))
    .trim()
    .split('\n')
    .map((tag_name) => ({ tag_name, draft: false, prerelease: false }))
  const facts = await collectFacts({
    source,
    version,
    releases,
    run,
    localManual: await readFile('docs/releases/current.md', 'utf8'),
  })
  const { changes, highlight } = renderChanges(repository, facts, null)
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
    entries: facts.history.length,
    ...artifact,
    readmePreview: !preview,
    asOf,
    published: false,
    modelCalled: false,
  }
  await write('release-preview.json', JSON.stringify(result, null, 2) + '\n')
  return result
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(
    await rehearse({
      reportPath: process.argv[2],
      output: process.argv[3],
      repository: process.env.GITHUB_REPOSITORY,
    }),
  )
}
