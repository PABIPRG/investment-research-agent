import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import { join, dirname } from 'node:path'
import { spawnSync } from 'node:child_process'

const scriptContent = fs.readFileSync(new URL('../scripts/server/update-huohuo', import.meta.url), 'utf8')
const pkg = '@pab-iprg/huohuo-dsh'
test('systemd wrapper separates package installation from readiness and preserves existing data', { skip: process.platform === 'win32' }, t => {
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
    if(key==='ExecStart')output('{ path='+f.prefix+'/host/node_modules/.bin/dsh ; argv[]= ... }')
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
    output(JSON.stringify({name:f.pkg,version:f.target,engines:{dsh:f.mode==='incompatible'?'0.2.2-rc.5':'0.2.1-rc.2',node:'^24.8.0'}}))
  }else if(args[0]==='dsh'&&args[1]==='--version'){
    output('0.2.1-rc.2')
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

function scenario(name, settings = {}) {
  const { instance = 'xx', target = '0.1.0-preview.15', old = '0.1.0-preview.14',
    source = old, running = old, mode = 'ok', requested } = settings
  const root = join(testRoot, name)
  const prefix = join(root, 'opt')
  const state = join(root, 'var/lib/huohuo-' + instance)
  const profile = join(state, 'dsh/profiles/web')
  const installed = join(profile, 'node_modules', pkg, 'package.json')
  const manifest = join(profile, 'package.json')
  const status = join(profile, 'huohuo-data/status.json')
  const active = join(root, 'active')
  const bin = join(root, 'bin')
  for (const path of [dirname(installed), dirname(status), join(prefix, 'node/bin'), join(state, 'workspace'), bin]) fs.mkdirSync(path, { recursive: true })
  const config = join(root, 'config.json')
  const log = join(root, 'log')
  fs.writeFileSync(installed, JSON.stringify({ version: old }))
  fs.writeFileSync(manifest, JSON.stringify({ dependencies: { [pkg]: source } }))
  fs.writeFileSync(status, JSON.stringify({ status: 'ready', version: running }))
  fs.writeFileSync(join(profile, 'huohuo-data/preserved.txt'), 'instance data')
  fs.writeFileSync(active, 'yes')
  fs.writeFileSync(config, JSON.stringify({ mode, instance, state, prefix, installed, manifest, status, target, active, pkg }))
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
  const result = spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, FIXTURE_CONF: config, FIXTURE_LOG: log } })
  const events = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(fs.readFileSync(join(profile, 'huohuo-data/preserved.txt'), 'utf8'), 'instance data')
  return { ...result, events, active: fs.readFileSync(active, 'utf8'), root }
}
const names = result => result.events.map(entry => entry[0])
function checked(name, settings, expected, check) {
  const result = scenario(name, settings)
  assert.deepEqual(names(result), expected, result.stdout + result.stderr)
  check(result)
  console.log('PASS ' + name)
}
checked('default-xx', {}, ['view','stop','backup','install','start'], result => {
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /火火 xx 已就绪，插件版本 0\.1\.0-preview\.15/)
  assert.equal(result.events[0][1], pkg+'@latest')
  assert.deepEqual(result.events[3].slice(-3), [pkg+'@0.1.0-preview.15','--save-exact','--ignore-scripts'])
  const backup = result.stdout.match(/备份 (.*dsh\.tgz)/)[1]
  const list = spawnSync('/usr/bin/tar', ['-tzf',backup],{encoding:'utf8'})
  assert.equal(list.status, 0, list.stderr)
  assert.match(list.stdout,/huohuo-data\/preserved\.txt/)
})
checked('same-version-no-restart',{old:'0.1.0-preview.15'},['view'], r=>assert.equal(r.status,0))
checked('same-version-local-package',{old:'0.1.0-preview.15',source:'file:/prior.tgz'},['view','stop','backup','install','start'], r=>assert.equal(r.status,0))
checked('same-installed-version-reload',{old:'0.1.0-preview.15',running:'0.1.0-preview.14'},['view','stop','start'], r=>assert.equal(r.status,0))
checked('another-instance',{instance:'xsj',requested:'preview'},['view','stop','backup','install','start'], r=>{
  assert.equal(r.events[0][1],pkg+'@preview')
  assert.equal(r.events[1][1],'huohuo-trial@xsj.service')
  assert.equal(r.status,0)
})
for(const [mode,settings,events] of [
  ['incompatible',{mode:'incompatible'},['view']],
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
})
