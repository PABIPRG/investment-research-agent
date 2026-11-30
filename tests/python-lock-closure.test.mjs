import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const paths = [
  'sidecar/requirements.lock',
  'sidecar/locks/requirements.linux-x64.lock',
  'sidecar/locks/requirements.win32-x64.lock',
]
const pinned = text => new Map([...text.matchAll(/^([\w.-]+)==([\w.+-]+)(?: \\)?$/gm)].map(match => [match[1], match[2]]))

test('插件哈希锁覆盖全部支持平台的固定依赖并保持版本一致', async () => {
  const plugin = await readFile('product/dsh-plugin/requirements.lock', 'utf8')
  const pluginPins = pinned(plugin)
  assert.ok(pluginPins.size > 0, '插件依赖锁为空或格式无效')
  for (const path of paths) {
    const platformPins = pinned(await readFile(path, 'utf8'))
    assert.ok(platformPins.size > 0, `${path} 为空或格式无效`)
    for (const [name, version] of platformPins) {
      assert.equal(pluginPins.get(name), version, `${path} 的 ${name}==${version} 未进入插件锁或版本冲突`)
    }
  }
  for (const block of plugin.split(/\n(?=[\w.-]+==)/)) {
    assert.match(block, /--hash=sha256:[a-f0-9]{64}/, `插件依赖缺少摘要：${block.split('\n')[0]}`)
  }
})
