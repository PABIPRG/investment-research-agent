import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPluginBoundary } from '../scripts/plugin-package-boundary.mjs'
import plugin from '../packages/dsh-plugin/package.json' with { type: 'json' }
const manifest = {
  name: plugin.name,
  bin: plugin.bin,
  engines: plugin.engines,
  peerDependencies: plugin.peerDependencies,
  peerDependenciesMeta: Object.fromEntries(
    Object.keys(plugin.peerDependencies).map((name) => [name, { optional: true }]),
  ),
}
const files = [
  'lib/product/tools/index.js',
  'lib/product/strategy-worker.js',
  'host.js',
  'launch.js',
  'agent.js',
  'client.js',
  'setup.js',
  'runtime/plugin-command.mjs',
  'component-release.json',
]
test('only the explicit setup helper is allowed and npx cannot bring its own DSH', () => {
  const plugin = manifest
  assertPluginBoundary(plugin, files)
  assert.throws(() => assertPluginBoundary(plugin, files.filter(file => file !== 'launch.js')), /launch\.js/)
  assert.throws(() => assertPluginBoundary({ ...plugin, peerDependenciesMeta: {} }, files))
  assert.throws(() =>
    assertPluginBoundary(
      plugin,
      files.filter((file) => file !== 'setup.js'),
    ),
  )
  for (const bin of [
    undefined,
    'setup.js',
    { 'huohuo-dsh': 'host.js' },
    { ...manifest.bin, start: 'host.js' },
  ])
    assert.throws(() => assertPluginBoundary({ ...plugin, bin }, files))
  for (const key of ['preinstall', 'install', 'postinstall'])
    assert.throws(() =>
      assertPluginBoundary({ ...plugin, scripts: { [key]: 'node setup.js setup' } }, files),
    )
})
test('the package requires its stated DSH range across peers without a bundled or directly installed host', () => {
  const host = '@deepseek-ai/dsh'
  assert.equal(manifest.engines.dsh, '*')
  assert.equal(manifest.peerDependencies[host], '*')
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '*')
  for (const extra of [
    { engines: {} },
    { peerDependencies: { ...manifest.peerDependencies, [host]: undefined } },
    { peerDependencies: { ...manifest.peerDependencies, [host + '-tools']: '0.2.1-rc.2' } },
    { dependencies: { [host]: '0.2.1-rc.2' } },
    { optionalDependencies: { [host]: 'latest' } },
  ])
    assert.throws(() => assertPluginBoundary({ ...manifest, ...extra }, files), /DSH/)
})
test('reject legacy entrypoints and private runtime data from plugin delivery', () => {
  assertPluginBoundary(manifest, files)
  for (const file of [
    'lib/product/dsh-plugin/connection.js',
    'lib/distribution/cli.js',
    'runtime/npm.mjs',
    'business.sqlite3',
    'business.sqlite3-wal',
    'instance.json',
    'credentials.json',
    'product.tgz',
  ]) {
    assert.throws(() => assertPluginBoundary(manifest, [...files, file]), undefined, file)
  }
  assert.throws(() => assertPluginBoundary({ ...manifest, bin: { huohuo: 'cli.js' } }, files))
  assert.throws(() =>
    assertPluginBoundary({ ...manifest, scripts: { postinstall: 'legacy' } }, files),
  )
})
