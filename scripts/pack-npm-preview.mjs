import './retired-distribution.mjs' // Historical implementation retained below for reference.
import { licenseFiles, licenseMetadata, copyLicenseFiles } from './license-files.mjs'
// Build an explicit experimental npm entry plus OS/CPU-filtered static asset packages.
import { readFile, writeFile, mkdir, copyFile, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { validateCatalog } from '../lib/distribution/bootstrap/catalog.js'
import { npmCommand } from '../runtime/npm.mjs'
import { assertDarwinArm64ReleaseFloor } from '../runtime/compatibility.mjs'
const [catalogPath, assetsPath, outputPath, version, distTag = 'preview'] = process.argv.slice(2)
if (!outputPath || !/^\d+\.\d+\.\d+(?:-(?:preview|next|rc)\.\d+)?$/.test(version ?? ''))
  throw new Error('需要：平台索引、按 SHA 存放的资源目录、输出目录和 X.Y.Z 或 X.Y.Z-(preview|next|rc).N 版本')
if (!['preview', 'next', 'latest'].includes(distTag))
  throw new Error('发布标签仅支持 preview、next 或 latest')
const catalog = validateCatalog(JSON.parse(await readFile(catalogPath, 'utf8')))
if (version.split('-')[0] !== catalog.version) throw new Error('入口版本与运行包版本不一致')
if (distTag === 'latest' && (version.includes('-') || catalog.releases.some(r => r.qualification !== 'qualified')))
  throw new Error('latest 标签仅允许全部平台已完成 qualified 验收的稳定版本')
for (const release of catalog.releases) assertDarwinArm64ReleaseFloor(release.platform)
const output = resolve(outputPath), assets = resolve(assetsPath)
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.npm-preview-'))
const execute = promisify(execFile), npm = npmCommand()
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const packages = []
async function pack(directory, manifest, expected) {
  manifest.license = licenseMetadata
  manifest.files = [...new Set([...manifest.files, ...licenseFiles])]
  await copyLicenseFiles(directory)
  expected = [...expected, ...licenseFiles]
  await writeFile(join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const { stdout } = await execute(npm.command, [...npm.prefix, 'pack', '--json', '--ignore-scripts', '--pack-destination', output,
    '--cache', join(output, 'npm-cache')], { cwd: directory })
  const [result] = JSON.parse(stdout)
  if (result.files.map(file => file.path).sort().join(',') !== expected.sort().join(',')) throw new Error('npm 包含额外文件')
  const file = join(output, result.filename)
  packages.push({ name: manifest.name, version, file, sha256: sha(await readFile(file)), bytes: result.size,
    os: manifest.os, cpu: manifest.cpu })
}
try {
  const optionalDependencies = {}
  for (const release of catalog.releases) {
    if (!['controlled-acceptance-only', 'qualified'].includes(release.qualification)) throw new Error('平台资格未声明')
    const platform = `${release.platform.os}-${release.platform.arch}`
    const name = `@pab-iprg/huohuo-assets-${platform}`
    const directory = join(stage, platform)
    await mkdir(join(directory, 'assets'), { recursive: true })
    const expected = ['package.json', 'README.md']
    for (const artifact of [release.runtime, release.pythonDependencies]) {
      if (!artifact.bundled) throw new Error('平台资源必须明确声明 bundled 并绑定内容摘要')
      const file = artifact.sha256 + '.tgz', raw = await readFile(join(assets, file))
      if (sha(raw) !== artifact.sha256 || raw.length !== artifact.downloadBytes) throw new Error('平台资源摘要或大小不一致')
      await copyFile(join(assets, file), join(directory, 'assets', file))
      expected.push('assets/' + file)
    }
    if (release.python.bundled || new URL(release.python.url).hostname.endsWith('.invalid')) throw new Error('Python 必须使用固定公开 HTTPS 地址')
    await writeFile(join(directory, 'README.md'), `# 火火 ${platform} 静态资源\n\n由 @pab-iprg/huohuo@${version} 自动选择；无需单独安装。仅包含固定运行包及带摘要的 Python 依赖下载清单。测试候选，各平台均需在目标机器验收。\n\n许可：PolyForm Noncommercial 1.0.0＋火火个人投资补充许可；个人投资免费，超出免费许可的商业用途另行授权。见包内 LICENSE、LICENSING.md 和第三方声明。\n`)
    await pack(directory, { name, version, description: `火火 ${platform} 固定安装资源`, os: [release.platform.os], cpu: [release.platform.arch],
      files: ['assets', 'README.md'], publishConfig: { access: 'public', tag: distTag } }, expected)
    release.assetPackage = { name, version }
    optionalDependencies[name] = version
  }
  validateCatalog(catalog)
  const directory = join(stage, 'entry')
  await mkdir(directory)
  const releaseFile = join(output, 'release.json')
  await writeFile(releaseFile, JSON.stringify(catalog, null, 2) + '\n')
  await execute(process.execPath, ['scripts/build-bootstrap.mjs', releaseFile, directory])
  await copyFile('packages/cli/README.md', join(directory, 'README.md'))
  const template = JSON.parse(await readFile('packages/cli/package.json', 'utf8'))
  const manifest = { ...template, version, description: distTag === 'latest' ? '火火投研伙伴多平台安装入口' : '火火多平台安装入口（公开预览）', optionalDependencies,
    publishConfig: { access: 'public', tag: distTag } }
  delete manifest.private
  await pack(directory, manifest, ['package.json', 'README.md', 'cli.js', 'release.json'])
  const report = { version, tag: distTag, packages, source: catalogPath }
  await writeFile(join(output, 'npm-preview-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally { await rm(stage, { recursive: true, force: true }) }
