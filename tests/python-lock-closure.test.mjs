import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const paths = [
  'sidecar/requirements.lock',
  'sidecar/locks/requirements.linux-x64.lock',
  'sidecar/locks/requirements.win32-x64.lock',
]
const pinned = text => new Map([...text.matchAll(/^([\w.-]+)==([\w.+-]+)(?: ; ([^\\\n]+))?(?: \\)?$/gm)].map(match => [match[1], { version: match[2], marker: match[3] }]))

test('插件哈希锁覆盖全部支持平台的固定依赖并保持版本一致', async () => {
  const plugin = await readFile('product/dsh-plugin/requirements.lock', 'utf8')
  const pluginPins = pinned(plugin)
  const basePins = pinned(await readFile(paths[0], 'utf8'))
  assert.ok(pluginPins.size > 0, '插件依赖锁为空或格式无效')
  for (const path of paths.slice(1)) {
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
