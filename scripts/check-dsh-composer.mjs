// Fixed-version compatibility gate, not a replacement for real-browser validation.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const root = new URL('../',import.meta.url)
const pkg = JSON.parse(await readFile(new URL('node_modules/@deepseek-ai/dsh-client-ui-conversation/package.json',root)))
assert.equal(pkg.version,'0.2.1-rc.2','DSH版本变化：先复核产品输入适配并重做浏览器验收')
const native = await readFile(new URL('node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js',root),'utf8')
for(const marker of ['data-composer-seat','data-composer-placeholder','data-placeholder','input.commands','placeholder.default'])assert.ok(native.includes(marker),'DSH输入契约缺少 '+marker)
const ui = ['ComposerMenu.tsx','MandatePicker.tsx','candidates.ts','context.ts','types.ts']
for(const name of ui){const source=await readFile(new URL('product/ui/references/'+name,root),'utf8');assert.ok(!source.includes('@deepseek-ai/'),'产品引用层不应直接依赖DSH类型：'+name);assert.ok(!/data-composer-seat|data-composer-placeholder|input\[type=file\]/.test(source),'原生DOM操作必须留在DSH适配层：'+name)}
const adapter=await readFile(new URL('product/ui/dsh/mandate-source.ts',root),'utf8')
assert.ok(!/queueMicrotask|sessionOf|menu\.getSnapshot/.test(adapter),'禁止恢复原生控制器时序依赖')
console.log('已核对DSH rc2输入标记、产品候选边界及原生重试适配。')
const webPatch = await readFile(new URL('node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml',root),'utf8')
assert.match(webPatch, /id: ui-permission\s+name: '@deepseek-ai\/dsh-client-ui-permission-presets'/)
const permissionHost = await readFile(new URL('node_modules/@deepseek-ai/dsh-client-ui-permission-presets/lib/index.js',root),'utf8')
assert.match(permissionHost, /function apply\(\) \{\}/, '权限 UI 的 host 行为发生变化，禁用前需要复核')
const questions = await readFile(new URL('node_modules/@deepseek-ai/dsh-client-ui-user-questions/lib/client.js',root),'utf8')
for (const marker of ['"data-question-key": pending.key','"aria-labelledby": `question-${pending.key}-${String(index)}`','questions:','pendingInteraction']) assert.ok(questions.includes(marker),'DSH实体类型展示适配需复核：'+marker)
