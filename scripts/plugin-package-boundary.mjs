import assert from 'node:assert/strict'

/** Shared by pack and CI; a runtime artifact must not carry alternate product entrypoints. */
export function assertPluginBoundary(manifest, paths) {
  assert.equal(manifest.name, '@pab-iprg/huohuo-dsh')
  assert.ok(!manifest.bin, '插件不能安装独立产品命令')
  assert.ok(!manifest.scripts || !Object.keys(manifest.scripts).some(key => /^(preinstall|install|postinstall)$/.test(key)), '插件不使用隐式安装器')
  const workerEntries = new Set(['lib/product/tools/index.js', 'lib/product/strategy-worker.js'])
  for (const path of paths) {
    assert.ok(!path.startsWith('lib/') || workerEntries.has(path), `非受控后台入口：${path}`)
    assert.ok(!path.startsWith('runtime/') || path === 'runtime/plugin-command.mjs', `多余运行入口：${path}`)
    assert.ok(!/(^|\/)(?:node_modules|tests|artifacts|instance|\.git|\.env)(\/|$)|\.(?:sqlite(?:3)?(?:-wal|-shm)?|db|pem|key)$/.test(path), `禁止运行数据：${path}`)
    assert.ok(!/(?:^|\/)(?:product\.tgz|credentials\.json|instance\.json|runtime\.json)$/.test(path), `禁止私有配置或独立产品：${path}`)
  }
  for (const path of [...workerEntries, 'host.js', 'agent.js', 'client.js', 'runtime/plugin-command.mjs', 'component-release.json']) assert.ok(paths.includes(path), `缺少插件入口：${path}`)
}
