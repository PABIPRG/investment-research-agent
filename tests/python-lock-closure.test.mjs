import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const windowsLock = 'sidecar/locks/requirements.win32-x64.lock'
const paths = [
  'sidecar/requirements.lock',
  'sidecar/locks/requirements.linux-x64.lock',
  windowsLock,
]
const pinned = text => new Map([...text.matchAll(/^([\w.-]+)==([\w.+-]+)(?: ; ([^\\\n]+))?(?: \\)?$/gm)].map(match => [match[1], { version: match[2], marker: match[3] }]))

test('插件哈希锁覆盖全部支持平台的固定依赖并保持版本一致', async () => {
  const plugin = await readFile('product/dsh-plugin/requirements.lock', 'utf8')
  const pluginPins = pinned(plugin)
  const basePins = pinned(await readFile(paths[0], 'utf8'))
  assert.ok(pluginPins.size > 0, '插件依赖锁为空或格式无效')
  for (const [name, pin] of pinned(await readFile('sidecar/requirements.txt', 'utf8'))) {
    assert.equal(basePins.get(name)?.version, pin.version, `直接依赖 ${name} 与业务锁不一致`)
  }
  for (const path of paths) {
    const platformPins = pinned(await readFile(path, 'utf8'))
    assert.ok(platformPins.size > 0, `${path} 为空或格式无效`)
    for (const [name, pin] of platformPins) {
      const pluginPin = pluginPins.get(name)
      assert.equal(pluginPin?.version, pin.version, `${path} 的 ${name}==${pin.version} 未进入插件锁或版本冲突`)
      if (!basePins.has(name)) {
        const system = path.includes('win32') ? 'Windows' : 'Linux'
        assert.match(pluginPin.marker ?? '', new RegExp(`platform_system == "${system}"`), `${name} 缺少 ${system} 平台标记`)
      }
    }
  }
  for (const block of plugin.split(/\n(?=[\w.-]+==)/)) {
    assert.match(block, /--hash=sha256:[a-f0-9]{64}/, `插件依赖缺少摘要：${block.split('\n')[0]}`)
  }
})

test('Windows 下载清单与当前锁文件、插件中的官方 wheel 摘要一致', async () => {
  const lock = await readFile(windowsLock, 'utf8')
  const index = JSON.parse(await readFile('sidecar/locks/windows-x64-artifacts.json', 'utf8'))
  const plugin = await readFile('product/dsh-plugin/requirements.lock', 'utf8')
  const blocks = new Map(plugin.split(/\n(?=[\w.-]+==)/).map(block => [block.split('==')[0], block]))
  const expected = pinned(lock)
  assert.equal(index.requirementsSha256, createHash('sha256').update(lock).digest('hex'))
  for (const wheel of index.wheels) {
    assert.ok(expected.has(wheel.name), `Windows 下载清单存在重复或未锁定的依赖 ${wheel.name}`)
    assert.equal(expected.get(wheel.name)?.version, wheel.version, wheel.filename)
    expected.delete(wheel.name)
    assert.match(wheel.sha256, /^[a-f0-9]{64}$/, wheel.filename)
    if (wheel.kind === 'upstream-wheel') {
      assert.ok(blocks.get(wheel.name)?.includes('--hash=sha256:' + wheel.sha256), wheel.filename)
    } else assert.equal(wheel.kind, 'local-wheel', wheel.filename)
  }
  assert.deepEqual([...expected.keys()], [], 'Windows 下载清单缺少锁定依赖')
})
