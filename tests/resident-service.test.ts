import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  hasResidentService, launchDaemon, linuxUnit, removeResidentService, residentLauncher, residentServiceName, windowsTaskScript,
} from '../distribution/bootstrap/service.js'

test('service names are scoped to the canonical installation', () => {
  assert.equal(residentServiceName('/a'), residentServiceName('/a'))
  assert.notEqual(residentServiceName('/a'), residentServiceName('/b'))
})

test('systemd runs the persistent launcher at boot and quotes literal path characters', () => {
  const unit = linuxUnit('/opt/Node 24/node', '/data/a %$"b/state/resident.mjs')
  assert.match(unit, /WantedBy=default.target/)
  assert.match(unit, /Restart=always/)
  assert.ok(unit.includes('ExecStart="/opt/Node 24/node" "/data/a %%$$\\"b/state/resident.mjs"'))
  assert.throws(() => linuxUnit('/opt/node', '/home/user/x\nExecStart=/bin/other'))
})

test('LaunchDaemon runs as the owner before login and escapes XML arguments', () => {
  const xml = launchDaemon('org.huohuo.test', 'owner', '/opt/node', '/Users/a & b/resident.mjs')
  assert.ok(xml.includes('<key>UserName</key><string>owner</string>'))
  assert.ok(xml.includes('/Users/a &amp; b/resident.mjs'))
  assert.ok(xml.includes('<key>RunAtLoad</key><true/>'))
  assert.ok(xml.includes('<key>KeepAlive</key><true/>'))
  assert.throws(() => launchDaemon('org.huohuo.test', 'root', '/opt/node', '/tmp/resident.mjs'))
  if (process.platform === 'darwin') assert.equal(spawnSync('/usr/bin/plutil', ['-lint', '--', '-'], { input: xml }).status, 0)
})

test('Windows task is boot triggered and keeps paths as data in a least-privilege owner task', () => {
  const home = "C:\\User's Data\\a & b"
  const script = windowsTaskScript('install', 'org.huohuo.test', 'C:\\Program Files\\node.exe', home + '\\state\\resident.mjs', home)
  assert.match(script, /Triggers.Create\(8\)/)
  assert.match(script, /Principal.UserId=\$sid/)
  assert.match(script, /Principal.LogonType=1 /)
  assert.match(script, /Principal.RunLevel=0 /)
  assert.match(script, /schtasks.exe.*\/RP '\*'/)
  assert.match(script, /ExecutionTimeLimit='PT0S'/)
  assert.ok(!script.includes(home))
  const encoded = script.match(/FromBase64String\('([a-zA-Z0-9+/=]+)'\)/)?.[1]
  assert.equal(JSON.parse(Buffer.from(encoded!, 'base64').toString()).home, home)
})

test('one persistent boot entry follows each active release and requests retry after unexpected exit', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-开机 test-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'state'))
  const entry = join(home, 'state', 'resident.mjs')
  await writeFile(entry, residentLauncher)
  for (const prefix of ['a', 'b']) {
    const releaseDigest = prefix.repeat(64)
    const runtime = join(home, 'releases', '1.0.0-' + releaseDigest.slice(0, 16), 'node_modules/@huohuo/research-agent/lib/distribution')
    await mkdir(runtime, { recursive: true })
    await writeFile(join(runtime, 'managed.js'), `exports.managed = async (command, home, noOpen) => console.log(JSON.stringify([command, home, noOpen, '${prefix}']));`)
    await writeFile(join(home, 'installation.json'), JSON.stringify({ format: 1, status: 'ready', home, releaseDigest, release: { version: '1.0.0' } }))
    const run = spawnSync(process.execPath, [entry], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.deepEqual(JSON.parse(run.stdout), ['start', home, true, prefix])
  }
  await writeFile(join(home, 'installation.json'), JSON.stringify({format: 1, status: 'uninstalled', home}))
  const unavailable = spawnSync(process.execPath, [entry], { encoding: 'utf8' })
  assert.equal(unavailable.status, 1)
  assert.match(unavailable.stderr, /尚无可启动的受管安装/)
})

test('removal without registration never touches a system manager; malformed receipts fail closed', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-service-receipt-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  assert.equal(await hasResidentService(home), false)
  await removeResidentService(home)
  await mkdir(join(home, 'state'))
  const path = join(home, 'state/resident-service.json')
  const invalid = JSON.stringify({format: 1, platform: process.platform, home: home + '-other', node: process.execPath})
  await writeFile(path, invalid)
  await assert.rejects(removeResidentService(home), /不符/)
  assert.equal(await readFile(path, 'utf8'), invalid)
})
