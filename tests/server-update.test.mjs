import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { join, dirname } from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import plugin from '../packages/dsh-plugin/package.json' with { type: 'json' }

const scriptContent = fs.readFileSync(new URL('../scripts/server/update-huohuo', import.meta.url), 'utf8')
const pkg = '@pab-iprg/huohuo-dsh'
test('systemd wrapper separates package installation from readiness and preserves existing data', { skip: process.platform === 'win32', concurrency: 4 }, async t => {
const testRoot = fs.mkdtempSync(join(tmpdir(), 'huohuo-update-test-'))
t.after(() => fs.rmSync(testRoot, { recursive: true, force: true }))
const fixtureProgram = String.raw`
const fs=require('node:fs'), {join,basename}=require('node:path'), {spawnSync}=require('node:child_process')
const p=process.env, a=process.argv.slice(2), cmd=basename(process.argv[1])
const log=(...entry)=>fs.appendFileSync(p.FIXTURE_LOG,JSON.stringify(entry)+'\n')
const config=()=>JSON.parse(fs.readFileSync(p.FIXTURE_CONF))
const f=config()
const put=(file,value)=>fs.writeFileSync(file,JSON.stringify(value))
function output(value){console.log(value)}
if(cmd==='systemctl'){
  const unit='huohuo-trial@'+f.instance+'.service'
  if(a.at(-1)!==unit) process.exit(81)
  if(a[0]==='show'){
    const key=a[a.indexOf('-p')+1]
    if(key==='User')output(f.mode==='bad-unit'?'wrong':'huohuo-'+f.instance)
    if(key==='WorkingDirectory')output(f.state+'/workspace')
    if(key==='Environment')output('HOME='+f.state+' DSH_HOME='+f.state+'/dsh')
    if(key==='ExecStart'){
      const path=f.prefix+'/host/node_modules/.bin/dsh'
      const unit='{ path='+path+' ; argv[]='+path+' '+f.argv+' ; ignore_errors=no ; start_time=[...] ; }'
      output(f.mode==='multi-command'?unit+' ; '+unit:unit)
    }
  }else if(a[0]==='is-active'){
    process.exit(fs.readFileSync(f.active,'utf8')==='yes'?0:3)
  }else if(a[0]==='is-failed'){
    process.exit(1)
  }else if(a[0]==='stop'){
    log('stop',unit);fs.writeFileSync(f.active,'no')
  }else if(a[0]==='start'){
    log('start',unit);fs.writeFileSync(f.active,'yes')
    if(f.mode!=='stale'){
      put(f.status+'.new',f.mode==='runtime-fail'
        ? {status:'failed',stage:'下载并校验业务依赖',error:'connection https://private.example/?token=secret-value token=secret-value',preparation:{failure:'incomplete-download',package:'akracer'}}
        : {status:'ready',version:JSON.parse(fs.readFileSync(f.installed)).version})
      fs.renameSync(f.status+'.new',f.status)
    }
  }else process.exit(85)
}else if(cmd==='runuser'){
  if(a[1]!=='huohuo-'+f.instance)process.exit(82)
  if(!a.includes('DSH_HOME='+f.state+'/dsh'))process.exit(83)
  const args=a.slice(a.indexOf('bash')+1)
  if(args[0]==='node'){
    const result=spawnSync(process.execPath,args.slice(1),{input:fs.readFileSync(0),stdio:['pipe','inherit','inherit']})
    process.exit(result.status??90)
  }
  if(args[0]==='npm'){
    log('view',args[2])
    if(f.mode==='registry-fail')process.exit(1)
    output(JSON.stringify({name:f.pkg,version:f.target,engines:{dsh:f.range,node:f.mode==='plugin-node'?'>=99.0.0':'^24.8.0 || ^26.0.0'}}))
  }else if(args[0]==='dsh'&&args[1]==='--version'){
    if(f.mode==='version-unavailable')process.exit(1)
    output(f.host)
  }else if(args[0]==='dsh'){
    log('install',...args.slice(1))
    if(f.mode==='install-fail')process.exit(1)
    put(f.installed,{version:f.target})
    put(f.manifest,{dependencies:{[f.pkg]:f.target}})
  }else process.exit(84)
}else if(cmd==='stat'){
  try{
    const s=fs.statSync(a.at(-1),{bigint:true})
    output(s.ino+':'+s.mtimeNs)
  }catch{process.exit(1)}
}else if(cmd==='flock'){
  process.exit(f.mode==='locked'?1:0)
}else if(cmd==='tar'){
  log('backup')
  if(f.mode==='backup-fail')process.exit(1)
  const result=spawnSync('/usr/bin/tar',a,{stdio:'inherit'})
  process.exit(result.status??91)
}
`

async function scenario(name, settings = {}) {
  const { instance = 'xx', target = '0.1.0-preview.15', old = '0.1.0-preview.14',
    source = old, running = old, mode = 'ok', requested, profileName='web', argv=profileName+' --host 127.0.0.1 --port 3789 --no-open' } = settings
  const root = join(testRoot, name)
  const prefix = join(root, 'opt')
  const state = join(root, 'var/lib/huohuo-' + instance)
  const profile = join(state, 'dsh/profiles',profileName)
  const installed = join(profile, 'node_modules', pkg, 'package.json')
  const manifest = join(profile, 'package.json')
  const status = join(profile, 'huohuo-data/status.json')
  const active = join(root, 'active')
  const bin = join(root, 'bin')
  for (const path of [dirname(installed), dirname(status), join(prefix, 'node/bin'), join(state, 'workspace'), bin]) fs.mkdirSync(path, { recursive: true })
  const config = join(root, 'config.json')
  const log = join(root, 'log')
  fs.writeFileSync(installed, JSON.stringify({ name:pkg,version: old }))
  fs.writeFileSync(manifest, JSON.stringify({ name:'dsh-profile-'+profileName, dependencies: { [pkg]: source },dsh:{profile:{bundles:mode==='inactive'?[]:[pkg]}} }))
  fs.writeFileSync(status, JSON.stringify({ status: 'ready', version: running }))
  fs.writeFileSync(join(profile, 'huohuo-data/preserved.txt'), 'instance data')
  if(mode==='migration')fs.writeFileSync(join(state,'dsh/profiles/.huohuo-migration.json'),'{}')
  if(mode==='migration-lock')fs.writeFileSync(join(state,'dsh/profiles/.huohuo-migrate.lock'),'{}')
  if(profileName==='huohuo'){
    // A migrated instance can still have a ready status and old data in Web.
    const other=join(state,'dsh/profiles/web/huohuo-data')
    fs.mkdirSync(other,{recursive:true})
    fs.writeFileSync(join(other,'status.json'),JSON.stringify({status:'ready',version:target}))
  }
  fs.writeFileSync(active, 'yes')
  const host = settings.host ?? '0.2.1-rc.2'
  const range = settings.range ?? (mode === 'incompatible' ? '0.2.2-rc.5' : '0.2.1-rc.2')
  const dsh = join(prefix, 'host/node_modules/@deepseek-ai/dsh')
  fs.mkdirSync(dsh, {recursive:true})
  fs.writeFileSync(join(dsh, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh', version: settings.installedHost ?? host, engines: {node: settings.hostNode},
  }))
  fs.writeFileSync(config, JSON.stringify({ mode, instance, state, prefix, installed, manifest, status, target, active, pkg, argv, host, range }))
  fs.writeFileSync(log, '')
  // The wrapper resolves npm-bundled semver; use a local module anchor in the fixture.
  const anchor = join(prefix, 'node/bin/npm')
  fs.writeFileSync(anchor, '')
  fs.mkdirSync(join(prefix, 'node/bin/node_modules'), { recursive: true })
  fs.symlinkSync(dirname(createRequire(import.meta.url).resolve('semver/package.json')), join(prefix, 'node/bin/node_modules/semver'), 'dir')
  for (const cmd of ['systemctl', 'runuser', 'stat', 'flock', 'tar']) {
    fs.writeFileSync(join(bin, cmd), '#!' + process.execPath + '\n' + fixtureProgram, { mode: 0o755 })
  }
  const script = join(root, 'update-huohuo')
  fs.writeFileSync(script, scriptContent
    .replace('export PATH=/usr/sbin', 'export PATH="' + bin + '":/usr/sbin')
    .replace("(( EUID == 0 )) || fail '请通过 sudo 执行。'", ':')
    .replace('prefix=/opt/huohuo-trial', 'prefix=' + prefix)
    .replace('state_dir=/var/lib/', 'state_dir=' + root + '/var/lib/')
    .replace('backup_root=/var/backups/huohuo-trial', 'backup_root=' + join(root, 'backups'))
    .replace('ready_timeout=900', 'ready_timeout=1'))
  const args = requested !== undefined || instance !== 'xx' ? [instance, ...(requested ? [requested] : [])] : []
  const env = { ...process.env, FIXTURE_CONF: config, FIXTURE_LOG: log }
  const result = await new Promise((resolve, reject) => {
    const child = execFile('/bin/bash', [script, ...args], { env }, (error, stdout, stderr) => {
      // Nonzero exits are part of the failure scenarios. Never accept a launch error or signal.
      if (error && !Number.isInteger(error.code)) return reject(error)
      resolve({ status: error?.code ?? 0, stdout, stderr })
    })
    // The mock runuser reads stdin through EOF, as it did with spawnSync.
    child.stdin.end()
  })
  const events = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(fs.readFileSync(join(profile, 'huohuo-data/preserved.txt'), 'utf8'), 'instance data')
  return { ...result, events, active: fs.readFileSync(active, 'utf8'), root }
}
const names = result => result.events.map(entry => entry[0])
const scenarios = []
function checked(name, settings, expected, check) {
  scenarios.push(t.test(name, async () => {
    const result = await scenario(name, settings)
    assert.deepEqual(names(result), expected, result.stdout + result.stderr)
    check(result)
  }))
}
checked('prerelease-host', {host:'0.2.2-rc.5',range:'>=0.2.1-rc.2 <0.3.0-0',profileName:'huohuo'}, ['view','stop','backup','install','start'], result => {
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.events[3].at(-3), pkg+'@0.1.0-preview.15')
})
checked('new-untested-host', {host:'9.0.0-beta.1',range:plugin.engines.dsh,profileName:'huohuo'}, ['view','stop','backup','install','start'], result => {
  assert.equal(result.status, 0, result.stderr)
})
checked('default-xx', {}, ['view','stop','backup','install','start'], result => {
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /火火 xx 已就绪，插件版本 0\.1\.0-preview\.15/)
  assert.equal(result.events[0][1], pkg+'@latest')
  assert.deepEqual(result.events[3].slice(1,4),['plugin','--profile','web'])
  assert.deepEqual(result.events[3].slice(-3), [pkg+'@0.1.0-preview.15','--save-exact','--ignore-scripts'])
  const backup = result.stdout.match(/备份 (.*dsh\.tgz)/)[1]
  const list = spawnSync('/usr/bin/tar', ['-tzf',backup],{encoding:'utf8'})
  assert.equal(list.status, 0, list.stderr)
  assert.match(list.stdout,/huohuo-data\/preserved\.txt/)
})
for(const [label,argv] of [['named','huohuo --port 4321 --no-open'],['explicit','--profile huohuo --host 127.0.0.1'],['equals','--profile=huohuo']]){
  checked('dedicated-'+label,{profileName:'huohuo',instance:'lcj',argv},['view','stop','backup','install','start'],r=>{
    assert.equal(r.status,0,r.stderr)
    assert.deepEqual(r.events[3].slice(1,4),['plugin','--profile','huohuo'])
    assert.match(r.stdout,/Profile huohuo/)
  })
}
checked('explicit-web',{argv:'--profile web --port 4321'},['view','stop','backup','install','start'],r=>{
  assert.equal(r.status,0,r.stderr)
  assert.deepEqual(r.events[3].slice(1,4),['plugin','--profile','web'])
})
checked('same-version-using-wrong-stale-status',{profileName:'huohuo',old:'0.1.0-preview.15',running:'0.1.0-preview.14'},['view','stop','start'],r=>assert.equal(r.status,0,r.stderr))
for(const [label,settings] of [
  ['unrelated',{argv:'other --port 4321'}],['missing',{argv:'--host 127.0.0.1'}],
  ['ambiguous',{argv:'web --profile huohuo'}],['override',{argv:'--profile=huohuo --profile=web'}],
  ['variable',{argv:'$PROFILE'}],['indirect',{argv:'plugin --profile web add test'}],
  ['unsafe',{argv:'web --from-default-profile huohuo'}],['multi',{mode:'multi-command'}],
  ['pending-migration',{mode:'migration'}],['migrating',{mode:'migration-lock'}],
  ['inactive',{mode:'inactive'}],['wrong-profile',{argv:'huohuo --port 4321'}]
])checked('reject-'+label,settings,[],r=>{
  assert.notEqual(r.status,0,r.stdout)
  assert.equal(r.active,'yes')
})
checked('same-version-no-restart',{old:'0.1.0-preview.15'},['view'], r=>assert.equal(r.status,0))
checked('same-version-local-package',{old:'0.1.0-preview.15',source:'file:/prior.tgz'},['view','stop','backup','install','start'], r=>assert.equal(r.status,0))
checked('same-installed-version-reload',{old:'0.1.0-preview.15',running:'0.1.0-preview.14'},['view','stop','start'], r=>assert.equal(r.status,0))
checked('another-instance',{instance:'xsj',requested:'preview'},['view','stop','backup','install','start'], r=>{
  assert.equal(r.events[0][1],pkg+'@preview')
  assert.equal(r.events[1][1],'huohuo-trial@xsj.service')
  assert.equal(r.status,0)
})
for(const [label,settings] of [
  ['incompatible',{mode:'incompatible'}],
  ['blank-range',{range:'  '}],
  ['invalid-host',{host:'unknown',range:'*'}],
  ['missing-version',{mode:'version-unavailable'}],
  ['plugin-node',{mode:'plugin-node'}],
  ['new-host-node',{host:'9.0.0-beta.1',range:'*',hostNode:'>=99.0.0'}],
  ['host-node',{host:'0.3.0-rc.4',range:'>=0.3.0-rc.1 <=0.3.0-rc.4',hostNode:'>=99.0.0'}],
  ['different-host',{installedHost:'0.3.0-rc.4'}],
]) checked(label,settings,['view','stop','backup','install','start'],result=>{
  assert.equal(result.status,0,result.stderr)
  assert.match(result.stderr,/提示/)
})
for(const [mode,settings,events] of [
  ['downgrade',{old:'0.1.0-preview.16'},['view']],
  ['wrong-unit',{mode:'bad-unit'},[]],
  ['lock-held',{mode:'locked'},[]],
  ['registry-fail',{mode:'registry-fail'},['view']],
  ['backup-fail',{mode:'backup-fail'},['view','stop','backup','start']],
  ['install-fail',{mode:'install-fail'},['view','stop','backup','install']],
  ['fresh-runtime-fail',{mode:'runtime-fail'},['view','stop','backup','install','start']],
  ['stale-runtime',{mode:'stale',running:'0.1.0-preview.15'},['view','stop','backup','install','start']],
]) checked(mode,settings,events,r=>{
  assert.equal(r.status,1,r.stdout+r.stderr)
  assert.equal(r.active,mode==='install-fail'?'no':'yes')
  if(mode==='stale-runtime')assert.match(r.stderr,/等待火火就绪超时/)
  if(mode==='fresh-runtime-fail'){
    assert.match(r.stdout,/插件包已更新到/)
    assert.match(r.stderr,/火火准备失败/)
    assert.match(r.stderr,/incomplete-download/)
    assert.match(r.stderr,/akracer/)
    assert.doesNotMatch(r.stderr,/private\.example|secret-value/)
  }
})

checked('same-version-preparation-failed',{old:'0.1.0-preview.15',running:'',mode:'runtime-fail'},['view','stop','start'], r=>{
  assert.equal(r.status,1)
  assert.match(r.stderr,/未创建重复备份/)
  assert.match(r.stdout,/跳过备份和重复安装/)
})
await Promise.all(scenarios)
})
