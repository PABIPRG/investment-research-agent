import { build } from 'esbuild'
import { readFile, writeFile, mkdir, mkdtemp, cp, copyFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { copyLicenseFiles, licenseFiles } from './license-files.mjs'
import { npmCommand } from '../runtime/npm.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(process.argv[2] ?? join(root, 'artifacts/dsh-plugin'))
const explicitVersion = process.argv[3]
const explicitTag = process.argv[4]
if (explicitVersion && !/^\d+\.\d+\.\d+(?:-(?:preview|next|rc)\.\d+)?$/.test(explicitVersion))
  throw new Error('插件版本须为 X.Y.Z 或 X.Y.Z-(preview|next|rc).N')
if (explicitTag && !['preview', 'next', 'latest'].includes(explicitTag))
  throw new Error('插件发布标签仅支持 preview、next 或 latest')
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.huohuo-plugin-stage-'))
try {
  const manifest = JSON.parse(
    await readFile(join(root, 'packages/dsh-plugin/package.json'), 'utf8'),
  )
  if (explicitVersion) manifest.version = explicitVersion
  if (explicitTag) manifest.publishConfig = { access: 'public', tag: explicitTag }
  if (manifest.publishConfig?.tag === 'latest' && manifest.version.includes('-'))
    throw new Error('latest 标签仅允许正式稳定版本号')
  const external = ['@deepseek-ai/*']
  for (const [entry, file] of [
    ['index.ts', 'host.js'],
    ['agent.ts', 'agent.js'],
  ]) {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [join(root, 'product/dsh-plugin', entry)],
      outfile: join(stage, file),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      external,
      metafile: true,
    })
    for (const dependency of result.metafile.outputs[join(stage, file)]?.imports ??
      Object.values(result.metafile.outputs).flatMap((x) => x.imports)) {
      if (!dependency.external || !dependency.path.startsWith('@deepseek-ai/')) continue
      const name = dependency.path.split('/').slice(0, 2).join('/')
      if (!manifest.peerDependencies[name]) throw new Error(`插件未声明实际宿主依赖：${name}`)
    }
  }
  const ui = await build({
    absWorkingDir: root,
    entryPoints: ['product/dsh-plugin/client.tsx'],
    outfile: join(stage, 'client.js'),
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    loader: { '.module.css': 'local-css' },
    write: false,
  })
  const js = ui.outputFiles.find((x) => x.path.endsWith('.js')).text
  const css = ui.outputFiles.find((x) => x.path.endsWith('.css'))?.text ?? ''
  await writeFile(
    join(stage, 'client.js'),
    `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory(require){const module={exports:{}};const exports=module.exports;const __HUOHUO_PLUGIN_CSS__=${JSON.stringify(css)};const __HUOHUO_CSS__=__HUOHUO_PLUGIN_CSS__;\n${js}\nreturn module.exports;}});\n`,
  )
  for (const file of ['README.md', 'cordis.patch.yml'])
    await copyFile(join(root, 'packages/dsh-plugin', file), join(stage, file))
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  await cp(join(root, 'product/skills/chat'), join(stage, 'skills'), { recursive: true })
  await cp(join(root, 'product/ui/assets'), join(stage, 'assets'), { recursive: true })
  await mkdir(join(stage, 'notification-entry'))
  for (const file of ['notification-entry.js', 'notification-entry.css'])
    await copyFile(join(root, 'ui', file), join(stage, 'notification-entry', file))
  await copyLicenseFiles(stage)
  const npm = npmCommand()
  const { stdout } = await promisify(execFile)(
    npm.command,
    [
      ...npm.prefix,
      'pack',
      '--json',
      '--ignore-scripts',
      '--pack-destination',
      output,
      '--cache',
      join(root, 'artifacts/npm-cache'),
    ],
    { cwd: stage },
  )
  const [packed] = JSON.parse(stdout)
  const paths = packed.files.map((x) => x.path)
  for (const file of [...licenseFiles, 'host.js', 'agent.js', 'client.js', 'cordis.patch.yml'])
    if (!paths.includes(file)) throw new Error(`插件包缺少 ${file}`)
  if (
    paths.some((path) =>
      /(^|\/)(?:node_modules|tests|sidecar|artifacts|instance|\.git)(\/|$)|\.(?:sqlite|db|pem|key)$/.test(
        path,
      ),
    )
  )
    throw new Error('插件包包含禁止内容')
  for (const file of packed.files) {
    if (/\/(?:Users|home)\/[^/\s"'`]+\//.test(await readFile(join(stage, file.path), 'utf8')))
      throw new Error(`插件含本机路径：${file.path}`)
  }
  const packedPath = join(output, packed.filename)
  const sha256 = createHash('sha256')
    .update(await readFile(packedPath))
    .digest('hex')
  // A fixed local version must not reuse pnpm's old file-spec cache after a rebuild.
  const tarball = join(
    output,
    packed.filename.replace(/\.tgz$/, '-' + sha256.slice(0, 12) + '.tgz'),
  )
  await copyFile(packedPath, tarball)
  const report = {
    name: manifest.name,
    version: manifest.version,
    tarball,
    sha256,
    files: paths,
    bytes: packed.size,
    published: false,
  }
  await writeFile(join(output, 'package-report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} finally {
  await rm(stage, { recursive: true, force: true })
}
