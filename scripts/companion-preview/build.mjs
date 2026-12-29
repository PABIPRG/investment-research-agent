// Standalone review artifact. Nothing here is included in the product bundle.
import { build, transform } from 'esbuild'
import { createRequire } from 'node:module'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { resolve, dirname } from 'node:path'

const source = import.meta.dirname
const root = resolve(source, '../..')
const companion = resolve(root, 'product/ui/assets/companion')
const output = resolve(root, 'artifacts/companion-preview/火火-Statechart.html')
const require = createRequire(import.meta.url)
const xstate = dirname(require.resolve('xstate/package.json'))
const read = (base, file) => readFile(resolve(base, file), 'utf8')
const data = async (filename, compress = false) => {
  const bytes = await readFile(resolve(companion, filename))
  return (compress ? gzipSync(bytes, { level: 9 }) : bytes).toString('base64')
}

const js = await build({
  entryPoints: [resolve(source, 'main.ts')],
  bundle: true,
  write: false,
  minify: true,
  format: 'iife',
  target: 'es2022',
  define: { 'import.meta.url': JSON.stringify('file:///huohuo/renderer.js') },
  nodePaths: [dirname(xstate)],
  legalComments: 'none',
})
const reminders = await read(root, 'product/ui/reminders/Reminder.module.css')
const pulse = reminders.slice(
  reminders.indexOf('.layer[data-risk-focus]'),
  reminders.indexOf('.actor {'),
)
if (!pulse.includes('@keyframes perimeter') || !pulse.includes('@keyframes settle'))
  throw new Error('Reminder focus CSS changed. Review the preview integration.')
const css = await transform(
  [
    pulse,
    await read(root, 'product/ui/reminders/Emphasis.module.css'),
    await read(source, 'preview.css'),
  ].join('\n'),
  { loader: 'css', minify: true },
)
const licenses = await Promise.all([
  read(xstate, 'LICENSE'),
  read(companion, 'vendor/THREE-LICENSE.txt'),
  read(root, 'node_modules/lucide-static/LICENSE'),
])

let html = await read(source, 'page.html')
for (const [tag, file] of Object.entries({
  style: css.code,
  poster: await data('idle-poster.png'),
  model: await data('huohuo-animated.glb', true),
  script: js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'),
  licenses: licenses.join('\n\n').replaceAll('-->', '—>'),
}))
  html = html.replace('{{' + tag + '}}', () => file)
for (const [tag, name] of html.matchAll(/\{\{icon:([\w-]+)\}\}/g)) {
  const svg = await read(root, 'node_modules/lucide-static/icons/' + name + '.svg')
  html = html.replace(tag, () =>
    svg.slice(svg.indexOf('<svg')).replace('<svg', '<svg aria-hidden="true"'),
  )
}
if (
  /\{\{(?:style|poster|model|script|licenses|icon:.*?)\}\}/.test(html) ||
  !html.includes(js.outputFiles[0].text.slice(0, 100))
) {
  throw new Error('Incomplete offline preview document')
}
await mkdir(dirname(output), { recursive: true })
await writeFile(output, html)
console.log(output, Math.ceil(Buffer.byteLength(html) / 1024) + ' KiB')
