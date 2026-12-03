import {readFile,readdir,lstat} from 'node:fs/promises'
import {join,posix} from 'node:path'
import {createHash} from 'node:crypto'

// 公开导出统一检测本机路径、代理配置目录和内部记录链接。
export const privateSourcePattern = /\/Users\/[^/\s"'`]+\/|\.codex[\\/]|https?:\/\/(?:linear\.app(?:[/?#]|$)|(?:chatgpt\.com|chat\.openai\.com)\/(?:c|space)(?:[/?#]|$))|codex:\/\/threads(?:[/?#]|$)/i

/** 核对导出 .mjs 的相对 .mjs 导入；只解析语法，不执行模块或探测网络。 */
export async function assertExportModuleDependencies(root,paths){
 const {default:ts}=await import('typescript')
 const selected=new Set(paths)
 for(const path of selected){
  if(!path.endsWith('.mjs'))continue
  const ast=ts.createSourceFile(path,await readFile(join(root,path),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS)
  const check=node=>{
   if(!node||!ts.isStringLiteralLike(node)||!node.text.startsWith('.'))return
   const specifier=node.text.split(/[?#]/)[0]
   if(!specifier.endsWith('.mjs'))return
   const target=posix.normalize(posix.join(posix.dirname(path),specifier))
   if(!selected.has(target))throw Error(`源码导出缺少模块依赖：${path} → ${target}`)
  }
  const visit=node=>{
   if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))check(node.moduleSpecifier)
   if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)check(node.arguments[0])
   ts.forEachChild(node,visit)
  }
  visit(ast)
 }
}

/** 只覆盖完全未动过的本工具导出。包括构建缓存在内的未知内容一律拒绝。 */
export async function assertPristineExport(root){
 if((await lstat(root)).isSymbolicLink())throw Error('拒绝覆盖符号链接导出目录')
 let manifest;try{manifest=JSON.parse(await readFile(join(root,'SOURCE-MANIFEST.json'),'utf8'))}catch{throw Error('拒绝覆盖：目录没有有效的来源清单')}
 if(!Array.isArray(manifest.files))throw Error('拒绝覆盖：清单无效')
 const expected=new Map(),directories=new Set()
 for(const f of manifest.files){
  if(typeof f.path!=='string'||f.path.startsWith('/')||f.path.split('/').some(p=>['..','.git',''].includes(p))||expected.has(f.path))throw Error('拒绝覆盖：清单路径无效')
  expected.set(f.path,f.sha256)
  let d=posix.dirname(f.path);while(d!=='.'){directories.add(d);d=posix.dirname(d)}
 }
 const found=new Set()
 async function walk(rel=''){
  for(const e of await readdir(join(root,rel),{withFileTypes:true})){
   const p=rel?`${rel}/${e.name}`:e.name
   if(e.name==='.git'||e.isSymbolicLink())throw Error('拒绝覆盖：含 Git 或符号链接 '+p)
   if(e.isDirectory()){if(!directories.has(p))throw Error('拒绝覆盖：未知目录（含缓存） '+p);await walk(p)}
   else if(p!=='SOURCE-MANIFEST.json'){
    if(!expected.has(p))throw Error('拒绝覆盖：未知文件 '+p)
    if(createHash('sha256').update(await readFile(join(root,p))).digest('hex')!==expected.get(p))throw Error('拒绝覆盖：源码已修改 '+p)
    found.add(p)
   }
  }
 }
 await walk();if(found.size!==expected.size)throw Error('拒绝覆盖：源码文件已删除')
}
