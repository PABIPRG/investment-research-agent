import assert from 'node:assert/strict'

/** Shared by pack and CI; a runtime artifact must not carry alternate product entrypoints. */
export function assertPluginBoundary(manifest, paths) {
  assert.equal(manifest.name, '@pab-iprg/huohuo-dsh')
  assert.deepEqual(manifest.bin, { 'huohuo-dsh': 'setup.js' }, '只允许显式安装 Profile 的入口')
  assert.ok(paths.includes('setup.js'), '缺少 Profile 安装入口')
  const range = manifest.engines?.dsh
  assert.ok(typeof range === 'string' && range.trim(), '插件必须声明 DSH 兼容范围')
  assert.equal(manifest.peerDependencies?.['@deepseek-ai/dsh'], range, 'DSH peer 必须与 engines.dsh 一致')
  for (const [name, peer] of Object.entries(manifest.peerDependencies ?? {})) {
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(peer, range, `DSH 组件范围不一致：${name}`)
    assert.equal(manifest.peerDependenciesMeta?.[name]?.optional, true, `npx 不能自动安装宿主依赖：${name}`)
  }
  for (const deps of [manifest.dependencies, manifest.optionalDependencies]) {
    for (const name of Object.keys(deps ?? {}))
      assert.ok(!name.startsWith('@deepseek-ai/'), `不能随插件安装 DSH 宿主依赖：${name}`)
  }
  assert.ok(!manifest.scripts || !Object.keys(manifest.scripts).some(key => /^(preinstall|install|postinstall)$/.test(key)), '插件不使用隐式安装器')
  const workerEntries = new Set(['lib/product/tools/index.js', 'lib/product/strategy-worker.js'])
  for (const path of paths) {
    assert.ok(!path.startsWith('lib/') || workerEntries.has(path), `非受控后台入口：${path}`)
    assert.ok(!path.startsWith('runtime/') || path === 'runtime/plugin-command.mjs', `多余运行入口：${path}`)
    assert.ok(!/(^|\/)(?:node_modules|tests|artifacts|instance|\.git|\.env)(\/|$)|\.(?:sqlite(?:3)?(?:-wal|-shm)?|db|pem|key)$/.test(path), `禁止运行数据：${path}`)
    assert.ok(!/(?:^|\/)(?:product\.tgz|credentials\.json|instance\.json|runtime\.json)$/.test(path), `禁止私有配置或独立产品：${path}`)
  }
  for (const path of [...workerEntries, 'host.js', 'launch.js', 'agent.js', 'client.js', 'runtime/plugin-command.mjs', 'component-release.json']) assert.ok(paths.includes(path), `缺少插件入口：${path}`)
}
