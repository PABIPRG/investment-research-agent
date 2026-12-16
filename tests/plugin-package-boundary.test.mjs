import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPluginBoundary } from '../scripts/plugin-package-boundary.mjs'
const manifest = { name: '@pab-iprg/huohuo-dsh', bin: { 'huohuo-dsh': 'setup.js' } }
const files = [
  'lib/product/tools/index.js',
  'lib/product/strategy-worker.js',
  'host.js',
  'agent.js',
  'client.js',
  'setup.js',
  'runtime/plugin-command.mjs',
  'component-release.json',
]
test('only the explicit setup helper is allowed and npx cannot bring its own DSH', () => {
  const peers = { '@deepseek-ai/dsh': '0.2.1-rc.2' }
  const plugin = {
    ...manifest,
    peerDependencies: peers,
    peerDependenciesMeta: { '@deepseek-ai/dsh': { optional: true } },
  }
  assertPluginBoundary(plugin, files)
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
