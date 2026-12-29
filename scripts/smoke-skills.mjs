// 可重复源码装配验收；受控模型，独立数据，不启动旧实例。
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile,symlink,mkdtemp,copyFile,realpath,lstat,rm} from 'node:fs/promises'
import {spawn} from 'node:child_process'
import {join,resolve,sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomBytes,randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {checkChatPort} from '../lib/distribution/chat.js'
import {workerLoop} from '../lib/distribution/worker.js'
import {resolvePython} from '../runtime/python.mjs'
import {prepareMigrationStrategyProfile} from './migration-strategy-profile.mjs'
const root=fileURLToPath(new URL('../',import.meta.url)),out=resolve(process.env.HUOHUO_SMOKE_OUT??join(root,'artifacts/skills-smoke'))
const channelsUat=process.argv.includes('--channels-uat')
const notificationUat=channelsUat||process.argv.includes('--bark-uat')
if(notificationUat&&(process.argv.length!==3||process.env.HUOHUO_SMOKE_REUSE))throw Error('提醒渠道验收须使用全新独立的合成渠道实例')
const business=notificationUat||process.argv.includes('--business'),migration=process.argv.includes('--migration')
const nativeFilesUat=process.argv.includes('--native-files-uat')
const deliverablesUat=process.argv.includes('--deliverables-uat')||nativeFilesUat
const deliverables=process.argv.includes('--deliverables')||deliverablesUat
const background=process.argv.includes('--security-background')
const strategy=process.argv.includes('--security-strategy')||background
const investment=process.argv.includes('--security-investment')
const security=process.argv.includes('--security')||investment||strategy
if(security&&!process.argv.includes('--serve'))throw Error('证券身份验收需要 --serve')
const activity=process.argv.includes('--activity'),failures=process.argv.includes('--failures')
const strategyKit=process.argv.includes('--strategy-kit-uat')
const intraday=process.argv.includes('--intraday-uat')
const strategyMode=process.argv.includes('--strategy')||strategyKit
const strategySignalMode=process.argv.includes('--strategy-signal')
const legacyLayout=process.argv.includes('--legacy-layout')
if(legacyLayout&&(!process.argv.includes('--strategy')||strategyKit))throw Error('旧布局回放需要独立 --strategy 实例')
if(failures&&!process.argv.includes('--serve'))throw Error('失败分支验收需要 --serve')
const homeArrival=process.argv.includes('--home-arrival-uat')
const motionUat=process.argv.includes('--motion-uat')
if(motionUat&&(process.argv.length!==3||process.env.HUOHUO_SMOKE_REUSE))throw Error('火火动作验收须使用全新独立的合成实例')
const evidence=homeArrival||motionUat||process.argv.includes('--evidence')
const feedbackUat=process.argv.includes('--conversation-feedback-uat')
const onboardingUat=process.argv.includes('--source-onboarding-uat')
const agreements=onboardingUat||feedbackUat||process.argv.includes('--source-agreements')
const watchSources=process.argv.includes('--watch-sources')
const revisions=process.argv.includes('--revision-impact')
const sources=revisions||agreements||watchSources||process.argv.includes('--sources')
if(revisions&&(agreements||watchSources))throw Error('行情更正验收需要单独的合成实例')
if(watchSources&&agreements)throw Error('做T观察验收需要单独的合成实例')
const lifecycle=process.argv.includes('--lifecycle')
const strategyChat=process.argv.includes('--strategy-chat-uat')
const composable=strategyChat||process.argv.includes('--composable')
const verifyUI=process.argv.includes('--verify-ui')
const verifySources=verifyUI&&sources&&!revisions&&!feedbackUat&&!onboardingUat&&!watchSources
if(verifyUI&&!composable&&!verifySources&&!legacyLayout&&!(business&&activity&&process.argv.includes('--dsh-controls')))throw Error('--verify-ui 只用于组合策略、资料源、旧布局或 DSH 控件验收')
const stockList=lifecycle||composable||process.argv.includes('--stock-list')
if((lifecycle||composable)&&(sources||deliverables||security||strategyMode||business||lifecycle&&composable))throw Error('联合验收需要独立实例')
const renameUat=process.argv.includes('--session-rename-uat')
const mandateCreate=process.argv.includes('--mandate-create-uat')
const exitOnInputClose=mandateCreate||intraday||feedbackUat||strategyChat||notificationUat||homeArrival||motionUat
const entityConfirmation=sources||stockList||process.argv.includes('--entity-confirmation')||renameUat||mandateCreate
// Browser suites supply their own checks and close the isolated fixture via stdin.
const browserSuite=onboardingUat||strategyKit||verifySources||(verifyUI&&composable)
if(entityConfirmation&&!exitOnInputClose&&!browserSuite&&!renameUat&&!process.argv.includes('--serve'))throw Error('实体确认验收需要 --serve')
if(evidence&&!homeArrival&&!motionUat&&!process.argv.includes('--serve'))throw Error('出处回放需要 --serve')
const activityExtra=Number(process.env.HUOHUO_ACTIVITY_EXTRA??3)
if(activity)assert.ok(Number.isInteger(activityExtra)&&activityExtra>=3&&activityExtra<=12,'合成待处理项数量须为3至12')
if(activity&&!process.argv.includes('--serve'))throw Error('动态页验收需要 --serve')
if(deliverables&&!deliverablesUat&&!process.argv.includes('--serve'))throw Error('成果交付回放需要 --serve')
if(migration&&!process.argv.includes('--serve'))throw Error('迁移组合验收需要 --serve')
const chatBundleName=process.env.HUOHUO_SMOKE_ISOLATED_BUNDLE==='1'?'@huohuo/chat-bundle-uat-'+Number(process.env.HUOHUO_SMOKE_WEB_PORT):strategyMode&&process.env.HUOHUO_SMOKE_WEB_PORT?'@huohuo/chat-bundle-strategy-'+Number(process.env.HUOHUO_SMOKE_WEB_PORT):background?'@huohuo/chat-bundle-security-background':strategy?'@huohuo/chat-bundle-security-strategy':investment?'@huohuo/chat-bundle-security-investment':security?'@huohuo/chat-bundle-security':failures?'@huohuo/chat-bundle-failures':evidence?'@huohuo/chat-bundle-evidence':migration?'@huohuo/chat-bundle-migration':deliverables?'@huohuo/chat-bundle-deliverables':'@huohuo/chat-bundle'
if(business&&!notificationUat&&!process.argv.includes('--serve'))throw Error('业务交互回放必须 --serve，由真实用户交互确认')
const keep=process.argv.includes('--serve')||strategyKit||exitOnInputClose||deliverablesUat||renameUat,port=Number(process.env.HUOHUO_SMOKE_PORT??18810),webPort=Number(process.env.HUOHUO_SMOKE_WEB_PORT??18811)
assert.notEqual(port,webPort)
await mkdir(out,{recursive:true});await checkChatPort(port);await checkChatPort(webPort)
const base=resolve(process.env.HUOHUO_SMOKE_TMP??join(out,'instances'));await mkdir(base,{recursive:true})
const reuse=process.env.HUOHUO_SMOKE_REUSE==='1'
if(verifySources&&reuse!==process.argv.includes('--after-restart'))throw Error('资料源重启验收需要同时设置 HUOHUO_SMOKE_REUSE=1 和 --after-restart')
if(onboardingUat&&(reuse||verifyUI||strategyChat||renameUat||mandateCreate||intraday||feedbackUat||legacyLayout||security||migration||activity||deliverables))throw Error('资料源恢复验收须使用全新独立实例')
if(strategyChat&&(reuse||verifyUI||renameUat||mandateCreate||intraday))throw Error('策略对话验收须使用全新独立实例')
if(reuse&&!migration&&!deliverables&&!investment&&!strategy&&!entityConfirmation)throw Error('仅独立迁移/成果/实体合成验收可复用测试实例')
const saved=reuse?JSON.parse(await readFile(join(out,'runtime.json'),'utf8')):null
const instance=saved?resolve(saved.instance):await mkdtemp(join(base,'skills-'))
assert.ok(resolve(instance).startsWith(base+sep+'skills-'),'不能复用非本脚本创建的验收目录')
const python=await resolvePython()
const config=saved?JSON.parse(await readFile(join(instance,'instance.json'),'utf8')):{version:1,host:'127.0.0.1',port,principal:randomUUID(),user_token:randomBytes(32).toString('base64url'),worker_token:randomBytes(32).toString('base64url'),database:join(instance,'business.sqlite'),dsh_home:join(instance,'dsh'),workspace:join(instance,'deepseek-harness','default-workspace'),provider:'huohuo-test',model:'demo-fixture',python:python.executable}
assert.ok(config.port===port&&config.provider==='huohuo-test'&&config.model==='demo-fixture'&&config.database===join(instance,'business.sqlite'),'验收配置不符，拒绝复用')
if(nativeFilesUat)assert.equal(config.workspace,join(instance,'deepseek-harness','default-workspace'),'原生文件回放须使用本次临时工作区')
await mkdir(config.workspace,{recursive:true});await writeFile(join(instance,'instance.json'),JSON.stringify(config),{mode:0o600})
// 故意放外部 Skill：必须既不出现在目录，也不能加载。
const rogue=join(config.workspace,'.agents/skills/external-skill');await mkdir(rogue,{recursive:true});await writeFile(join(rogue,'SKILL.md'),'---\nname: external-skill\ndescription: forbidden fixture\n---\nMUST NOT LOAD\n')
const modules=join(root,'node_modules');await mkdir(join(modules,'@huohuo'),{recursive:true})
async function link(target,path){try{await symlink(target,path,process.platform==='win32'?'junction':'dir')}catch(e){
 if(e.code!=='EEXIST')throw e
 if(await realpath(path)===await realpath(target))return
 if(!(await lstat(path)).isSymbolicLink())throw e
 await rm(path,{force:true});await symlink(target,path,process.platform==='win32'?'junction':'dir')
}}
await link(root,join(modules,'@huohuo/research-agent'));await link(join(root,'ui'),join(modules,'@huohuo/chat-ui'))
const workerProfile=join(config.dsh_home,'profiles/huohuo-worker'),chatProfile=join(config.dsh_home,'profiles/huohuo-chat')
for(const [dir,bundles] of [[workerProfile,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-sdk-app','@huohuo/research-agent']],[chatProfile,['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',chatBundleName]]]){
 await mkdir(dir,{recursive:true});await link(modules,join(dir,'node_modules'))
 await writeFile(join(dir,'package.json'),JSON.stringify({name:'huohuo-smoke-profile',private:true,dsh:{profile:{bundles}}}))
}
// Stable source-local bundle link; its content is the current product patch.
const bundle=join(out,'chat-bundle');await mkdir(bundle,{recursive:true})
await writeFile(join(bundle,'package.json'),JSON.stringify({name:chatBundleName,version:'1.0.0',private:true,dsh:{bundle:{patch:'./cordis.patch.yml'}},engines:{dsh:'0.2.1-rc.2'}}))
await copyFile(join(root,'product/bundle/chat.patch.yml'),join(bundle,'cordis.patch.yml'));await link(bundle,join(modules,chatBundleName))
const disabled='- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n- id: llm-deepseek\n  disabled: true\n- id: llm-deepseek-account\n  disabled: true\n- id: llm-pi-ai\n  disabled: true\n'
await writeFile(join(workerProfile,'cordis.patch.yml'),disabled+`- insert:\n    - id: controlled-worker-model\n      name: '${join(root,'lib/tests/followup-model.js')}'\n`)
const exitOnEof=exitOnInputClose||browserSuite?`    - id: mandate-uat-exit\n      name: '${join(root,'lib/tests/mandate-uat-exit.js')}'\n`:''
// The system Documents path on macOS does not follow HOME. Keep the DSH
// default inside this smoke instance, including on hosts without a folder picker.
const isolatedWorkspace=`- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(instance)}\n`
await writeFile(join(chatProfile,'cordis.patch.yml'),disabled+isolatedWorkspace+`- id: agent-default-model\n  config:\n    provider: huohuo-skills-fixture\n    model: controlled\n- insert:\n    - id: controlled-chat-model\n      name: '${join(root,sources?'lib/tests/source-connections-model.js':strategyChat?'lib/tests/strategy-chat-model.js':stockList?'lib/tests/stock-list-model.js':entityConfirmation?'lib/tests/entity-confirmation-model.js':strategy?'lib/tests/security-strategy-model.js':investment?'lib/tests/security-investment-model.js':security?'lib/tests/security-loop-model.js':failures?'lib/tests/failure-model.js':evidence?'lib/tests/evidence-model.js':deliverables?'lib/tests/deliverables-model.js':business?'lib/tests/business-model.js':'lib/tests/progressive-model.js')}'\n${exitOnEof}${keep||browserSuite?'':`    - id: controlled-audit\n      name: '${join(root,'lib/tests/progressive-runtime-audit.js')}'\n`}`)
if(migration)await prepareMigrationStrategyProfile(root,config)
const proof=join(instance,'proof.jsonl'),report=join(instance,'report.json')
const env={...(channelsUat?{HUOHUO_CHANNELS_UAT:'1'}:{}),...(nativeFilesUat?{HUOHUO_NATIVE_FIXTURE:instance}:{}),...(mandateCreate?{HUOHUO_INDEX_UAT:'1'}:{}),PATH:process.env.PATH,HOME:join(instance,'home'),TMPDIR:join(instance,'tmp'),LANG:'en_US.UTF-8',PYTHONUTF8:'1',DSH_TELEMETRY_DISABLED:'1',DSH_HOME:config.dsh_home,HUOHUO_SKILLS_PROOF:proof,HUOHUO_SKILLS_REPORT:report,...(lifecycle?{HUOHUO_LIFECYCLE:'1'}:{})}
await mkdir(env.TMPDIR,{recursive:true});await mkdir(env.HOME,{recursive:true})
if(onboardingUat)env.HUOHUO_SOURCE_ONBOARDING='1'
if(motionUat)env.HUOHUO_MOTION_UAT='1'
// workerLoop 在本进程装配 DSH；组合回放同样必须使用隔离 HOME 和无密钥环境。
if(migration){
 process.env.HOME=env.HOME;process.env.TMPDIR=env.TMPDIR
 for(const key of ['DEEPSEEK_API_KEY','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy'])delete process.env[key]
}
const controller=new AbortController();let api,web,worker;let closing=false;let webLog='';let apiLog='';let workerError
async function stop(p){if(!p||p.exitCode!==null||p.signalCode!==null)return;const done=new Promise(r=>p.once('exit',r));if(exitOnEof){p.stdin.end();await done;return}p.kill('SIGTERM');const timer=setTimeout(()=>p.kill('SIGKILL'),5000);await done;clearTimeout(timer)}
async function cleanup(){if(closing)return;closing=true;controller.abort();await worker?.catch(()=>{});await stop(web);await stop(api);await writeFile(join(out,'runtime-stopped.json'),JSON.stringify({stopped_at:new Date().toISOString(),ports:[port,webPort]}));await writeFile(join(out,'runtime.log'),webLog);await writeFile(join(out,'api.log'),apiLog)}
const interrupted=()=>{void cleanup().then(()=>process.exit(130))};process.on('SIGTERM',interrupted);process.on('SIGINT',interrupted)
try{
 api=spawn(config.python,[join(root,intraday?'tests/intraday_ui_server.py':sources?'tests/source-connections-ui-server.py':stockList?'tests/stock-list-ui-server.py':entityConfirmation?'tests/entity-confirmation-ui-server.py':security?'tests/security-loop-ui-server.py':strategySignalMode?'tests/strategy_signal_ui_server.py':strategyMode?'tests/strategy_ui_server.py':failures?'tests/failure_ui_server.py':evidence?'tests/evidence-ui-server.py':activity?'tests/activity_ui_server.py':deliverables?'tests/deliverables-ui-server.py':(migration||notificationUat)?'tests/migration_ui_server.py':'tests/night_research_server.py'),join(instance,'instance.json'),...(legacyLayout?['--legacy-layout']:revisions?['--revision-impact']:watchSources?['--watch-sources']:feedbackUat?['--agreements','--feedback']:agreements?['--agreements']:composable?['--composable']:lifecycle?['--lifecycle',...(process.argv.includes('--missing-filings')?['--missing-filings']:[])]:[])],{cwd:root,env:{...env,...(investment?{HUOHUO_SECURITY_INV:'1'}:{}),...(strategy?{HUOHUO_SECURITY_STRATEGY:'1'}:{}),...(background?{HUOHUO_SECURITY_BACKGROUND:'1'}:{}),...(activity?{HUOHUO_ACTIVITY_EXTRA:String(activityExtra),...(process.argv.includes('--dsh-controls')?{HUOHUO_CONTROL_FORMS:'1'}:{})}:{}),PYTHONPATH:join(root,'sidecar'),PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe']})
 api.stderr.on('data',d=>apiLog+=d)
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('API startup timed out')),15000);api.stdout.once('data',()=>{clearTimeout(t);res()});api.once('exit',()=>{clearTimeout(t);rej(Error(apiLog))});api.once('error',rej)})
 if(background){
  const {strategyLoop}=await import('../lib/distribution/strategy-worker.js')
  worker=strategyLoop(config,'controlled-security-worker',controller.signal).catch(e=>{if(!controller.signal.aborted){workerError=e;controller.abort()}})
 }
 if(keep&&!notificationUat&&!intraday&&!entityConfirmation&&!activity&&!evidence&&!failures&&!security&&!strategyMode&&!strategySignalMode)worker=workerLoop(config,controller.signal).catch(e=>{if(!controller.signal.aborted){workerError=e;controller.abort()}})
 let launchUrl
 web=spawn(process.execPath,[join(modules,'@deepseek-ai/dsh/lib/bin.js'),'--profile','huohuo-chat','--host','127.0.0.1','--port',String(webPort),'--no-open'],{cwd:config.workspace,env:{...env,HUOHUO_CHAT_API:`http://127.0.0.1:${port}`,HUOHUO_USER_TOKEN:config.user_token,HUOHUO_CHAT_WEB_ORIGIN:`http://127.0.0.1:${webPort}`},stdio:[exitOnEof?'pipe':'ignore','pipe','pipe']})
 for(const stream of [web.stdout,web.stderr])stream.on('data',d=>{const raw=String(d);launchUrl??=raw.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s\u001b]+/)?.[0];webLog+=raw.replace(/\?token=[^\s\u001b]+/g,'?token=[redacted]')})
 for(let i=0;i<300&&!launchUrl;i++){if(web.exitCode!==null)throw Error('Web exited: '+webLog.slice(-4000));await delay(100)}
 assert.ok(launchUrl,'Web startup timed out: '+webLog.slice(-4000))
 await writeFile(join(out,'runtime.json'),JSON.stringify({instance,workspace:config.workspace,launchUrl,api:port,web:webPort,model:'controlled',provider:'synthetic',source_linked:true}),{mode:0o600})
 if(verifyUI){
  process.env.HUOHUO_SMOKE_OUT=out
  if(composable)await import('./uat-composable.mjs')
  else if(verifySources)await import(agreements?'./uat-source-agreements.mjs':'./uat-source-connections.mjs')
  else if(legacyLayout)await import('./uat-strategy-layout.mjs')
  else await import('./uat-dsh-controls.mjs')
 }
 else if(channelsUat){const {verifyChannels}=await import('./uat-push-channels.mjs');await verifyChannels(out)}
 else if(notificationUat){const {verifyBark}=await import('./uat-bark.mjs');await verifyBark(out)}
 else if(feedbackUat){const {verifyConversationFeedback}=await import('./uat-conversation-feedback.mjs');await verifyConversationFeedback(out)}
 else if(mandateCreate){const {verifyMandateCreate}=await import('./uat-mandate-create.mjs');await verifyMandateCreate(out)}
 else if(onboardingUat){const {verifySourceOnboarding}=await import('./uat-source-onboarding.mjs');await verifySourceOnboarding(out)}
 else if(strategyChat){const {verifyStrategyChat}=await import('./uat-strategy-chat.mjs');await verifyStrategyChat(out)}
 else if(strategyKit){const {verifyStrategyKit}=await import('./uat-strategy-kit.mjs');await verifyStrategyKit(out)}
 else if(renameUat){
  process.env.HUOHUO_SMOKE_OUT=out
  await import('./uat-session-rename.mjs')
 }
 else if(deliverablesUat){
  process.env.HUOHUO_SMOKE_OUT=out
  if(nativeFilesUat)await import('./uat-native-files.mjs')
  else if(reuse)await import('./uat-deliverables-restart.mjs')
  else await import('./uat-deliverables.mjs')
 }
 else if(motionUat){const {verifyMotion}=await import('./uat-companion-motion.mjs');await verifyMotion(out)}
 else if(homeArrival){process.env.HUOHUO_SMOKE_OUT=out;await import('./uat-home-arrival.mjs')}
 else if(intraday){const {verifyIntraday}=await import('./uat-intraday.mjs');await verifyIntraday(out)}
 else if(keep){console.log('内部回放环境已就绪：仅接受回放编号，不支持自然语言或填写真实 API Key。用户冒烟请使用 docs/启动指引.md 的持久实例入口。回放入口存于 artifacts/skills-smoke/runtime.json；Ctrl+C 只停止本次服务。');if(!controller.signal.aborted)await new Promise(r=>controller.signal.addEventListener('abort',r,{once:true}));if(workerError)throw workerError}
 else{
  let result
  for(let i=0;i<1200;i++){try{result=JSON.parse(await readFile(report,'utf8'));break}catch{}await delay(100)}
  assert.ok(result,'回放超时：'+webLog.slice(-3000));await copyFile(report,join(out,'report.json'));await copyFile(proof,join(out,'proof.jsonl')).catch(e=>{if(e.code!=='ENOENT')throw e})
  assert.equal(result.status,'passed',JSON.stringify(result));console.log(`Skill 原生装配：${result.cases.length} 项回放 passed，业务副作用已核对。`)
 }
}catch(e){console.error(e);process.exitCode=1}finally{await cleanup()}
