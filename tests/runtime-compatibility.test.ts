import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { assertRuntimeVersion, runtimeEngines } from '../runtime/compatibility.mjs'

test('Node 24 和 26 共用明确的稳定版本范围，拒绝低版本和未验证主版本', () => {
  for (const version of ['24.8.0', '24.15.0', '24.99.99', '26.0.0', '26.7.0']) {
    assert.doesNotThrow(() => assertRuntimeVersion('node', version))
  }
  for (const version of ['22.17.0', '24.7.9', '25.0.0', '27.0.0', '26.0.0-rc.1', 'unknown']) {
    assert.throws(() => assertRuntimeVersion('node', version), error => {
      assert.match(String(error), /当前 Node.js/)
      assert.ok(String(error).includes(version))
      assert.ok(String(error).includes(runtimeEngines.node))
      assert.match(String(error), /重新打开终端/)
      return true
    })
  }
})

test('npm 检查与声明一致，错误包含当前值和恢复动作', () => {
  for (const version of ['11.0.0', '11.12.1', '11.19.0']) assert.doesNotThrow(() => assertRuntimeVersion('npm', version))
  for (const version of ['10.9.0', '12.0.0', '11.0.0-beta.1', 'unknown']) {
    assert.throws(() => assertRuntimeVersion('npm', version), error => {
      assert.ok(String(error).includes(version))
      assert.ok(String(error).includes(runtimeEngines.npm))
      assert.match(String(error), /npm --version/)
      return true
    })
  }
})

test('运行包、入口包和锁文件声明与安装策略相同', async () => {
  const root = JSON.parse(await readFile('package.json', 'utf8'))
  const cli = JSON.parse(await readFile('packages/cli/package.json', 'utf8'))
  const lock = JSON.parse(await readFile('npm-shrinkwrap.json', 'utf8'))
  for (const manifest of [root, cli, lock.packages['']]) {
    assert.equal(manifest.engines.node, runtimeEngines.node)
    assert.equal(manifest.engines.npm, runtimeEngines.npm)
  }
})
