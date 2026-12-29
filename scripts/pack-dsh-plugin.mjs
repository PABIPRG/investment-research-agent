import { strategyDownloads } from './strategy-downloads.mjs'
import { assertPluginBoundary } from './plugin-package-boundary.mjs'
import { build } from 'esbuild'
import { readFile, writeFile, mkdir, mkdtemp, cp, copyFile, rm, readdir, chmod } from 'node:fs/promises'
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
const source = process.argv[5]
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
  if (explicitTag === 'preview' && source !== undefined) {
    if (!/^[a-f0-9]{40}$/.test(source)) throw Error('预览包的源码提交无效。')
    manifest.huohuo.previewSource = source
  }
  if (manifest.publishConfig?.tag === 'latest' && manifest.version.includes('-'))
    throw new Error('latest 标签仅允许正式稳定版本号')
  // npm exec must use the user's DSH, not install a temporary host ahead of it on PATH.
  // DSH still checks the declared host peer versions when activating this bundle.
  manifest.peerDependenciesMeta = Object.fromEntries(
    Object.keys(manifest.peerDependencies).map(name => [name, { optional: true }]),
  )
  await build({
    absWorkingDir: root,
    entryPoints: ['distribution/profile-cli.ts'],
    outfile: join(stage, 'setup.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
  })
  await chmod(join(stage, 'setup.js'), 0o755)
  const external = []
  const hostPeers = { name: 'host-peers', setup(builder) {
    builder.onResolve({ filter: /^@deepseek-ai\// }, args => args.path === '@deepseek-ai/dsh-sdk-client' ? undefined : { path: args.path, external: true })
  } }
  for (const [entry, file] of [
    ['index.ts', 'host.js'],
    ['launch.ts', 'launch.js'],
    ['agent.ts', 'agent.js'],
    ['../chat/workspace-files.ts', 'files.js'],
    ['model-relay.ts', 'model-relay.js'],
    ['../tools/index.ts', 'lib/product/tools/index.js'],
    ['../strategy-worker.ts', 'lib/product/strategy-worker.js'],
  ]) {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [join(root, 'product/dsh-plugin', entry)],
      outfile: join(stage, file),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      external, plugins: [hostPeers],
      metafile: true,
    })
    for (const dependency of result.metafile.outputs[join(stage, file)]?.imports ??
      Object.values(result.metafile.outputs).flatMap((x) => x.imports)) {
      if (!dependency.external || !dependency.path.startsWith('@deepseek-ai/')) continue
      const name = dependency.path.split('/').slice(0, 2).join('/')
      if (!manifest.peerDependencies[name]) throw new Error(`插件未声明实际宿主依赖：${name}`)
    }
  }
  manifest.files.push('component-release.json', 'python-catalog.json', 'requirements.lock', 'build-requirements.lock', 'lib', 'runtime', 'sidecar', 'product', 'research.patch.yml', 'strategy.patch.yml', 'model-relay.js')
  for (const file of ['python-catalog.json', 'requirements.lock', 'build-requirements.lock']) await copyFile(join(root, 'product/dsh-plugin', file), join(stage, file))
  await mkdir(join(stage, 'runtime'))
  await copyFile(join(root, 'runtime/plugin-command.mjs'), join(stage, 'runtime/plugin-command.mjs'))
  await cp(join(root, 'sidecar/huohuo'), join(stage, 'sidecar/huohuo'), { recursive: true, filter: path => !path.includes('__pycache__') && !path.endsWith('.npmignore') && !/\.py[co]$/.test(path) })
  await cp(join(root, 'product/skills/bounded-quote'), join(stage, 'product/skills/bounded-quote'), { recursive: true })
  await copyFile(join(root, 'product/bundle/cordis.patch.yml'), join(stage, 'research.patch.yml'))
  await copyFile(join(root, 'product/profile/huohuo-strategy-worker.yml'), join(stage, 'strategy.patch.yml'))
  const ui = await build({
    absWorkingDir: root,
    define: await strategyDownloads(),
    entryPoints: ['product/dsh-plugin/client.tsx'],
    outfile: join(stage, 'client.js'),
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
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
  for (const file of ['notification-entry.js', 'notification-entry.css', 'webpush-sw.js'])
    await copyFile(join(root, 'ui', file), join(stage, 'notification-entry', file))
  await copyLicenseFiles(stage)
  const files = {}, migrations = {}
  async function inventory(directory, prefix = '') {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name
      if (entry.isDirectory()) await inventory(join(directory, entry.name), name + '/')
      else {
        const hash = createHash('sha256').update(await readFile(join(directory, entry.name))).digest('hex')
        files[name] = hash
        if (/^sidecar\/huohuo\/research_partner\/migrations\/.*\.sql$/.test(name)) migrations[entry.name] = hash
      }
    }
  }
  await inventory(stage)
  const components = { version: manifest.version, files, migrations }
  await writeFile(join(stage, 'component-release.json'), JSON.stringify({ format: 1,
    ...components, id: createHash('sha256').update(JSON.stringify(components)).digest('hex') }, null, 2) + '\n')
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
  for (const file of [...licenseFiles, 'host.js', 'agent.js', 'files.js', 'client.js', 'cordis.patch.yml'])
    if (!paths.includes(file)) throw new Error(`插件包缺少 ${file}`)
  if (
    paths.some((path) =>
      /(^|\/)(?:node_modules|tests|artifacts|instance|\.git)(\/|$)|\.(?:sqlite(?:3)?(?:-wal|-shm)?|db|pem|key)$/.test(
        path,
      ),
    )
  )
    throw new Error('插件包包含禁止内容')
  assertPluginBoundary(manifest, paths)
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
