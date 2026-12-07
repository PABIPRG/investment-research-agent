// Business classification stays in Python; this file generates its product display projection.
import { spawnSync } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import prettier from 'prettier'
import { resolvePython } from '../runtime/python.mjs'
const root = new URL('../', import.meta.url), check = process.argv.includes('--check')
const python = await resolvePython()
const result = spawnSync(python.executable, ['-X', 'utf8', '-c', `import ast,json,pathlib
t=ast.parse(pathlib.Path('sidecar/huohuo/research_entities/registry/entity_types.py').read_text())
groups=next(ast.literal_eval(n.value) for n in t.body if isinstance(n,ast.AnnAssign) and isinstance(n.target,ast.Name) and n.target.id=='PARENT_CATEGORIES')
types=[dict(zip(('code','parent','name'),[ast.literal_eval(a) for a in n.args[:3]])) for n in ast.walk(t) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='_type']
print(json.dumps({'groups':groups,'types':types},ensure_ascii=False))`], {cwd:root, encoding:'utf8'})
if (result.status !== 0) throw Error(result.stderr)
const facts = JSON.parse(result.stdout)
const display = JSON.parse(await readFile(new URL('product/entities/presentation.json', root), 'utf8'))
const expected = facts.types.map(t => t.code).sort()
if (JSON.stringify(Object.keys(display).sort()) !== JSON.stringify(expected)) throw Error('实体展示映射必须与现有实体注册表完全对应')
const catalog = Object.fromEntries(facts.types.map(t => {
  const item = display[t.code]
  if (!facts.groups[t.parent] || Object.keys(item).sort().join(',') !== 'icon,label' || !item.label || !/^[a-z0-9-]+$/.test(item.icon)) throw Error('无效实体展示配置：'+t.code)
  return [t.code, {...t, ...item}]
}))
const pkg = JSON.parse(await readFile(new URL('node_modules/lucide-static/package.json', root), 'utf8'))
const icons = {}, hashes = {}
for (const name of [...new Set([...Object.values(display).map(d => d.icon), 'search'])].sort()) {
  const svg = await readFile(new URL(`node_modules/lucide-static/icons/${name}.svg`, root), 'utf8')
  if (!svg.includes('viewBox="0 0 24 24"') || /<script|<foreignObject|(?:href|onload)=/i.test(svg)) throw Error('图标不符合本地静态 SVG 契约：'+name)
  icons[name] = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
  hashes[name] = createHash('sha256').update(svg).digest('hex')
}
const format = JSON.parse(await readFile(new URL('.prettierrc.json', root), 'utf8'))
async function output(path, content) {
  const url = new URL(path, root)
  if (check) {
    if ((await readFile(url,'utf8')).replaceAll('\r\n','\n') !== content) throw Error('实体展示产物已过期：'+path+'；运行 npm run tools:generate')
  } else {
    await mkdir(dirname(fileURLToPath(url)),{recursive:true})
    await writeFile(url,content)
  }
}
const banner = '// 自动生成；分类来自 Python 实体注册表，展示配置来自 product/entities/presentation.json。\n'
await output('product/entities/presentation.generated.ts', await prettier.format(banner+`export const entityGroups = ${JSON.stringify(facts.groups)} as const\nexport const entityTypes = ${JSON.stringify(catalog)} as const\n`, {...format, parser:'typescript'}))
await output('product/ui/entities/icons.generated.ts', await prettier.format(`// 自动生成自 lucide-static ${pkg.version}；许可见 third-party/LUCIDE-LICENSE。\nexport const entityIconMasks = ${JSON.stringify(icons)} as const\n`, {...format, parser:'typescript'}))
await output('third-party/LUCIDE-LICENSE', await readFile(new URL('node_modules/lucide-static/LICENSE',root),'utf8'))
await output('third-party/lucide-icons.json',JSON.stringify({package:'lucide-static',version:pkg.version,license:'LUCIDE-LICENSE',source:pkg.repository.url,icons:hashes},null,2)+'\n')
console.log(`已${check?'核对':'生成'} ${expected.length} 个实体类型、${Object.keys(icons).length} 个本地 Lucide 图标`)
