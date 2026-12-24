import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {assertPristineExport,assertExportModuleDependencies} from '../scripts/export-handoff-guard.mjs'
for(const mutation of ['git','modified','unknown','symlink'])test('导出覆盖保护 '+mutation,async()=>{
 const base=await mkdtemp(join(tmpdir(),'handoff-guard-'));const root=join(base,'export');await mkdir(root)
 await writeFile(join(root,'README.md'),'original')
 await writeFile(join(root,'SOURCE-MANIFEST.json'),JSON.stringify({files:[{path:'README.md',sha256:createHash('sha256').update('original').digest('hex')}]}))
 try{
  await assertPristineExport(root)
  if(mutation==='git')await mkdir(join(root,'.git'))
  if(mutation==='modified')await writeFile(join(root,'README.md'),'coworker edit')
  if(mutation==='unknown')await writeFile(join(root,'new-file.txt'),'coworker file')
  if(mutation==='symlink')await symlink(root,join(base,'link'))
  await assert.rejects(assertPristineExport(mutation==='symlink'?join(base,'link'):root),/拒绝/)
 }finally{await rm(base,{recursive:true})}
})

for(const statement of [
 "import { release } from '../scripts/release.mjs'",
 "export { release } from '../scripts/release.mjs'",
 "const release = () => import('../scripts/release.mjs')",
])test('导出拒绝遗漏相对模块：'+statement,async t=>{
 const root=await mkdtemp(join(tmpdir(),'handoff-dependencies-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 await mkdir(join(root,'tests'));await mkdir(join(root,'scripts'))
 await writeFile(join(root,'tests/release.test.mjs'),statement)
 // 模块在源仓存在，但不在导出清单中，不能依靠源仓解析通过。
 await writeFile(join(root,'scripts/release.mjs'),'throw Error("must not execute")')
 await assert.rejects(assertExportModuleDependencies(root,['tests/release.test.mjs']),/源码导出缺少模块依赖.*scripts\/release\.mjs/)
 await assertExportModuleDependencies(root,['tests/release.test.mjs','scripts/release.mjs'])
})
test('导出检查递归依赖，不把注释或外部包当作本地模块',async t=>{
 const root=await mkdtemp(join(tmpdir(),'handoff-dependencies-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 await writeFile(join(root,'entry.mjs'),"import './middle.mjs'; import 'external-package'; // import './missing.mjs'\n")
 await writeFile(join(root,'middle.mjs'),"export * from './leaf.mjs'")
 await writeFile(join(root,'leaf.mjs'),'throw Error("must not execute")')
 await assert.rejects(assertExportModuleDependencies(root,['entry.mjs','middle.mjs']),/middle\.mjs.*leaf\.mjs/)
 await assertExportModuleDependencies(root,['entry.mjs','middle.mjs','leaf.mjs'])
})
