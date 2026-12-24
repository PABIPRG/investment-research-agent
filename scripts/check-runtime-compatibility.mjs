import { readFile } from 'node:fs/promises'
import { runtimeEngines } from '../runtime/compatibility.mjs'
import { supportsDsh } from '../runtime/dsh-compatibility.mjs'
import plugin from '../packages/dsh-plugin/package.json' with { type: 'json' }
import satisfies from 'semver/functions/satisfies.js'

if (plugin.engines.node !== runtimeEngines.node) throw Error('插件的 Node.js 范围与安装器不一致')
for (const path of ['package.json', 'packages/cli/package.json', 'npm-shrinkwrap.json']) {
  const input = JSON.parse(await readFile(new URL('../' + path, import.meta.url), 'utf8'))
  const manifest = path === 'npm-shrinkwrap.json' ? input.packages[''] : input
  for (const [kind, range] of Object.entries(runtimeEngines)) {
    if (manifest.engines?.[kind] !== range) throw new Error(`${path} 的 engines.${kind} 必须与 runtime/compatibility.mjs 一致：${range}`)
  }
  if (path === 'packages/cli/package.json') continue
  if (manifest.engines.dsh !== plugin.engines.dsh ||
    !supportsDsh(manifest.dependencies['@deepseek-ai/dsh'], plugin.engines.dsh) ||
    !satisfies(manifest.dependencies['@deepseek-ai/cordis'], plugin.peerDependencies['@deepseek-ai/cordis']))
    throw Error(path + ' 的 DSH 范围或构建依赖与插件兼容声明不一致')
}
