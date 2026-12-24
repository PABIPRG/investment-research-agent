import { strategyDownloads } from './strategy-downloads.mjs'
import { build } from 'esbuild'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
const root = fileURLToPath(new URL('../', import.meta.url))
// Reuse the official shell React singleton and rc2 menu primitives. Only our own code/CSS is bundled.
const result = await build({ absWorkingDir: root, entryPoints: ['product/ui/client.tsx'], bundle: true,
  format: 'cjs', platform: 'browser', target: 'es2022', jsx: 'automatic', external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  define: await strategyDownloads(),
  outfile: 'ui/client.js', write: false, loader: { '.module.css': 'local-css' }, legalComments: 'inline' })
const js = result.outputFiles.find(file => file.path.endsWith('.js')).text
const css = result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? ''
await mkdir(join(root, 'ui'), { recursive: true })
await writeFile(join(root, 'ui/client.js'), `window.__ModuleLoader__.load({id:"@huohuo/chat-ui",factory(require){const module={exports:{}};const exports=module.exports;const __HUOHUO_CSS__=${JSON.stringify(css)};\n${js}\nreturn module.exports;}});\n`)
await writeFile(join(root, 'ui/host.js'), 'export { apply, inject } from "@huohuo/research-agent/ui-host";\n')
const runtime = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const ui = JSON.parse(await readFile(join(root, 'product/ui/package.json'), 'utf8'))
// Ship the UI and its host as one exact release, including prerelease versions.
ui.version = runtime.version
ui.license = 'SEE LICENSE IN ../LICENSE'
ui.peerDependencies = { ...ui.peerDependencies, [runtime.name]: runtime.version }
await writeFile(join(root, 'ui/package.json'), JSON.stringify(ui, null, 2) + '\n')
console.log('已构建火火客户端插件（使用 DSH 共享 React）')

// Public, credential-free entry loads before the authenticated DSH shell.
await build({ absWorkingDir: root, entryPoints: ['product/ui/notification-entry/client.ts'], bundle: true,
  format: 'iife', platform: 'browser', target: 'es2022', outfile: 'ui/notification-entry.js', legalComments: 'inline' })

await build({ absWorkingDir: root, entryPoints: ['product/ui/webpush/sw.ts'], bundle: true,
  format: 'iife', platform: 'browser', target: 'es2022', outfile: 'ui/webpush-sw.js', legalComments: 'inline' })
