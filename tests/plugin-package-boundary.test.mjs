import test from 'node:test'
import assert from 'node:assert/strict'
import { assertPluginBoundary } from '../scripts/plugin-package-boundary.mjs'
const manifest = { name: '@pab-iprg/huohuo-dsh' }
const files = ['lib/product/tools/index.js','lib/product/strategy-worker.js','host.js','agent.js','client.js','runtime/plugin-command.mjs','component-release.json']
test('reject legacy entrypoints and private runtime data from plugin delivery', () => {
  assertPluginBoundary(manifest, files)
  for (const file of ['lib/product/dsh-plugin/connection.js','lib/distribution/cli.js','runtime/npm.mjs','business.sqlite3','business.sqlite3-wal','instance.json','credentials.json','product.tgz']) {
    assert.throws(() => assertPluginBoundary(manifest, [...files,file]), undefined, file)
  }
  assert.throws(() => assertPluginBoundary({...manifest,bin:{huohuo:'cli.js'}},files))
  assert.throws(() => assertPluginBoundary({...manifest,scripts:{postinstall:'legacy'}},files))
})
