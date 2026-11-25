import { readFile } from 'node:fs/promises'
import { runtimeEngines } from '../runtime/compatibility.mjs'

for (const path of ['package.json', 'packages/cli/package.json', 'npm-shrinkwrap.json']) {
  const input = JSON.parse(await readFile(new URL('../' + path, import.meta.url), 'utf8'))
  const manifest = path === 'npm-shrinkwrap.json' ? input.packages[''] : input
  for (const [kind, range] of Object.entries(runtimeEngines)) {
    if (manifest.engines?.[kind] !== range) throw new Error(`${path} 的 engines.${kind} 必须与 runtime/compatibility.mjs 一致：${range}`)
  }
}
