// 精选产品源码导出。构建与实例永远不参与遍历；归档时间固定，可重复产生同一 SHA。
import {mkdir,readdir,readFile,writeFile,copyFile,rm,lstat} from 'node:fs/promises'
import {join,resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {assertPristineExport,assertExportModuleDependencies,privateSourcePattern} from './export-handoff-guard.mjs'
import {resolvePython} from '../runtime/python.mjs'
const run=promisify(execFile),root=fileURLToPath(new URL('../',import.meta.url))
const fresh=process.argv[2]==='--fresh-out'
const out=fresh?resolve(process.argv[3]):join(root,'artifacts/handoff'),dest=join(out,'investment-research-agent')
const roots=['distribution','product','runtime','sidecar','tests','third-party','design/huohuo','.github']
const publicDocs=['README.en.md','docs/提醒渠道.md','docs/提醒渠道.en.md','docs/老用户切换指南.md','docs/老用户切换指南.en.md','docs/对外介绍与投稿清单.md','docs/运行验证状态.md','docs/依赖安全修复验证.md','docs/单插件升级准备优化.md','docs/releases/current.md']
const files=['.gitleaks.toml','docs/数据与隐私.md','docs/安全维护.md','LICENSE','LICENSES/PolyForm-Noncommercial-1.0.0.md','LICENSES/Huohuo-Personal-Investment-1.0.0.md','LICENSING.md','CONTRIBUTING.md','SECURITY.md','DESIGN.md','scripts/license-files.mjs','scripts/pack-dsh-plugin.mjs','scripts/plugin-package-boundary.mjs','scripts/retired-distribution.mjs','scripts/verify-plugin-phase6.mjs','scripts/verify-plugin-upgrade-matrix.mjs','scripts/verify-plugin-risk-paths.mjs','scripts/verify-plugin-stability.mjs','scripts/verify-plugin-upgrade-series.mjs','scripts/observe-plugin-storage.mjs','scripts/plugin-storage-snapshot.mjs','scripts/measure-plugin-storage.mjs','scripts/verify-plugin-storage.mjs','scripts/prepare-public-repo.mjs','scripts/verify-npm-release.mjs','scripts/create-github-release.mjs',
  'scripts/serve-dsh-plugin-uat.mjs','packages/dsh-plugin/package.json','packages/dsh-plugin/cordis.patch.yml','packages/dsh-plugin/README.md','docs/DSH插件首版设计与验收.md','scripts/check-runtime-compatibility.mjs','.gitignore','.prettierrc.json','scripts/check-capabilities.mjs','scripts/check-ui-source.mjs','AGENTS.md','README.md','package.json','npm-shrinkwrap.json','tsconfig.json',
 'scripts/build-bootstrap.mjs','scripts/pack-platform-entry.mjs','scripts/create-bootstrap-release.mjs','scripts/package-python-wheels.py','scripts/pack-distribution.mjs','scripts/measure-distribution.mjs',
 'packages/cli/package.json','packages/cli/README.md','docs/Node26兼容验证.md','docs/Linux安装与升级验证.md',
 'scripts/uat-notification-recovery.mjs','scripts/uat-ux-recovery.mjs','scripts/uat-runtime-settings.mjs','scripts/uat-strategy-layout.mjs','scripts/uat-strategy-kit.mjs','scripts/uat-strategy-chat.mjs','scripts/uat-dialog-return.mjs','scripts/uat-phone-layout.mjs','scripts/uat-phone-entries.mjs',
 'scripts/uat-intraday.mjs','scripts/uat-mandate-presentation.mjs','scripts/uat-conversation-feedback.mjs',
 'scripts/prepare-windows-preview.mjs','scripts/pack-npm-preview.mjs','docs/Windows安装与验收.md',
 'scripts/uat-mandate-create.mjs',
 'scripts/server/update-huohuo','docs/服务器批量更新与下载恢复.md','scripts/build-chat-ui.mjs','scripts/generate-research-tools.mjs','scripts/start.mjs','scripts/update-instance.mjs','scripts/smoke.mjs','scripts/smoke-provenance.mjs','scripts/smoke-skills.mjs','scripts/migration-strategy-profile.mjs','scripts/smoke-strategy-runtime.mjs','scripts/uat-skills.mjs','scripts/package-release.mjs','scripts/export-handoff.mjs','scripts/export-handoff-guard.mjs','scripts/render-architecture.py','scripts/verify-release.mjs',
 'scripts/export-brand-assets.py','docs/火火外观接入.md','scripts/uat-deliverables.mjs','scripts/uat-deliverables-restart.mjs','scripts/uat-native-files.mjs','scripts/uat-session-rename.mjs','scripts/uat-reminders.mjs','scripts/uat-reminder-clarity.mjs','scripts/uat-integrated-failures.mjs','scripts/uat-mandate-detail.mjs','scripts/uat-mandate-chat.mjs','scripts/uat-mandate-history-pages.mjs','scripts/seed-mandate-history-uat.py','scripts/check-dsh-composer.mjs','scripts/uat-activity-density.mjs','scripts/uat-activity-history.mjs','scripts/uat-activity-summary.mjs','scripts/uat-evidence.mjs','scripts/uat-home-arrival.mjs','scripts/uat-question-overflow.mjs','scripts/uat-dsh-browser.mjs','scripts/uat-dsh-controls.mjs','scripts/uat-notification-entry.mjs',
 'docs/低吸与做T提醒.md','docs/动态页委托读取修复.md','docs/动态页层级设计与验收.md','docs/提醒可读性与回车验收.md','docs/研究与数据覆盖缺口.md','docs/通知回访认证.md','docs/提醒闭环优化.md','docs/委托详情布局优化.md','docs/委托引用与对话跟进.md','docs/失败处理分支设计与验收.md','docs/待提交工作区集成与验收.md','docs/DSH输入适配边界.md','docs/研究成果交付设计与实施.md',
 'docs/单插件架构与阶段验收.md','docs/单插件阶段一二验证.md','docs/单插件阶段三验证.md','docs/单插件阶段四验证.md','docs/单插件完整检查.md','docs/单插件阶段五验证.md','docs/单插件阶段六验证.md','docs/单插件阶段七验证.md','docs/单插件阶段八验证.md','docs/单次研究历史分页验证.md','docs/单插件模型等待边界验证.md','docs/单插件磁盘保留规则与验证.md','docs/单插件代码交付与生态发布准备.md','docs/单插件本地组合验证.md','docs/单插件PR审查记录.md','docs/单插件双入口亲自验收.md','docs/单插件首次准备进展验证.md','docs/单插件preview13发布准备.md','scripts/local-plugin-entry.mjs','scripts/build-local-install-kit.mjs','scripts/verify-plugin-model-boundary.mjs','scripts/verify-plugin-preparation-control.mjs','scripts/verify-plugin-history.mjs','scripts/verify-plugin-business.mjs','scripts/verify-plugin-business-commands.mjs','scripts/verify-plugin-revision.mjs','scripts/verify-plugin-background.mjs','scripts/verify-plugin-model.mjs','docs/单插件最小验证.md','scripts/lock-plugin-python.mjs','scripts/single-plugin-spike.mjs','scripts/plugin-consumer-control.mjs','scripts/verify-plugin-lifecycle.mjs','scripts/verify-single-plugin.mjs','scripts/verify-dsh-matrix.mjs','scripts/verify-single-plugin-strategy.mjs',
 'docs/Skill与Tool能力目录.md','docs/聊天业务操作实施计划.md','docs/聊天业务操作验收.md','docs/策略能力使用指南.md','docs/阅读入口.md','docs/火火常驻与服务器配对.md','docs/插件完整界面接入.md','docs/消推机制与代码审核.md','docs/消推算法.md','docs/本机使用流程与交付工作.md','docs/当前架构与装配.md','docs/架构对齐与验证.md','docs/启动指引.md','docs/开发指引.md','docs/交付与验收.md']
const forbidden=/(^|\/)(?:node_modules|lib|artifacts|__pycache__|\.git|\.venv|\.instance|\.cache)(\/|$)|(?:^|\/)(?:instance|credentials|secrets)\.json$|(?:^|\/)\.env(?:\.|$)|\.(?:blend|blend1|pyc|sqlite3?|db|tgz|pem|key)$/i
async function walk(rel){for(const item of await readdir(join(root,rel),{withFileTypes:true})){
 const path=`${rel}/${item.name}`
 if(forbidden.test(path))continue
 if(item.isSymbolicLink())throw Error('不能导出符号链接 '+path)
 // 三个仅绑定历史实例的运行脚本保留在本地，不进入新仓。
 if(['tests/final-package-startup.mjs','tests/worker-finish-runtime.mjs','tests/night-research-runtime.mjs'].includes(path))continue
 if(item.isDirectory())await walk(path);else files.push(path)
}}
for(const dir of [...roots,'docs/architecture','docs/设计基线','docs/概念','docs/实现记录'])await walk(dir)
files.push('scripts/release-plan.mjs', 'scripts/release-notes.mjs', 'scripts/release-model.mjs', 'scripts/release-readme.mjs', 'scripts/rehearse-release.mjs')
files.push('scripts/release-auto-preview.mjs','scripts/release-context.mjs', 'docs/releases/context.md', 'docs/releases/glossary.md', 'docs/releases/style.md')
files.push(...publicDocs)
files.push('scripts/run-ci-tests.py', 'scripts/verify-plugin-stock-list.mjs', 'scripts/uat-bark.mjs', 'scripts/uat-push-channels.mjs')
files.push('scripts/uat-source-controls.mjs', 'scripts/uat-source-scope.mjs', 'scripts/uat-source-interactions.mjs')
files.push('scripts/uat-companion-motion.mjs')
files.push(...[
 'README.md','package.json','package-lock.json','build.mjs','verify.mjs','page.html','preview.css',
 'main.ts','graph.ts','stage.ts','statechart.ts',
].map(name=>'scripts/companion-preview/'+name))
files.push('scripts/uat-stock-list.mjs', 'scripts/uat-listed-markets.mjs', 'scripts/uat-listed-chat.mjs', 'scripts/uat-source-connections.mjs', 'scripts/uat-source-agreements.mjs', 'scripts/uat-source-onboarding.mjs', 'scripts/uat-revision-impact.mjs', 'scripts/uat-watch-sources.mjs', 'scripts/uat-lifecycle.mjs')
files.push('scripts/generate-entity-presentation.mjs', 'scripts/strategy-downloads.mjs', 'scripts/build-strategy-kit.py')
files.push('docs/动态资产池示例.md', 'scripts/find-asset-pool-examples.py')
files.push('docs/策略数据源与覆盖.md', 'scripts/verify-strategies.mjs', 'scripts/strategy-verification-report.mjs', 'scripts/strategy-verification-source.mjs', 'scripts/uat-composable.mjs')
const manifest=[]
const fixedReplayTimePattern=/Date\.parse\(['"]20[0-9]{2}-/i
for(const path of [...new Set(files)].sort()){
 if(forbidden.test(path))throw Error('禁止路径 '+path)
 const data=await readFile(join(root,path))
 if(/\.(?:md|ts|tsx|mjs|py|json|yml|mmd|svg)$/.test(path)&&(privateSourcePattern.test(data.toString())||fixedReplayTimePattern.test(data.toString())))throw Error('开发者路径或内部敏感记录泄漏 '+path)
 manifest.push({path,sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length})
}
await assertExportModuleDependencies(root,manifest.map(item=>item.path))
await mkdir(out,{recursive:!fresh})
let exists=true;try{await lstat(dest)}catch(e){if(e.code!=='ENOENT')throw e;exists=false}
if(exists){await assertPristineExport(dest);await rm(dest,{recursive:true})}
await mkdir(dest)
for(const {path} of manifest){await mkdir(dirname(join(dest,path)),{recursive:true});await copyFile(join(root,path),join(dest,path))}
await writeFile(join(dest,'SOURCE-MANIFEST.json'),JSON.stringify({format:1,product:'investment-research-agent',history:'independent root intended; no .git exported',files:manifest},null,2)+'\n')
const archive=join(out,'investment-research-agent-source.zip'),python=await resolvePython()
await run(python.executable,['-c',`import zipfile,pathlib,sys
root=pathlib.Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2],'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
 for p in sorted(root.rglob('*')):
  if p.is_file():
   i=zipfile.ZipInfo(p.relative_to(root).as_posix(),(1980,1,1,0,0,0));i.compress_type=zipfile.ZIP_DEFLATED;i.external_attr=0o100644<<16;z.writestr(i,p.read_bytes())`,dest,archive])
const sha256=createHash('sha256').update(await readFile(archive)).digest('hex')
await writeFile(archive+'.sha256',`${sha256}  investment-research-agent-source.zip\n`)
await writeFile(join(out,'handoff-report.json'),JSON.stringify({source_root:root,export_root:dest,archive,sha256,files:manifest.length+1,excluded:['historical docs with developer paths','historical runtime scripts','instances and secrets','dependencies and caches','build outputs','artifacts','.git'],files_manifest:manifest},null,2)+'\n')
console.log(JSON.stringify({archive,sha256,files:manifest.length+1},null,2))
