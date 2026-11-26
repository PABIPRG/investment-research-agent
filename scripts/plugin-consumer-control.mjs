// Local acceptance helper; only operates on an explicitly selected, owned isolated consumer.
import { readFile, writeFile, access, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
const root = process.env.HUOHUO_SPIKE_ROOT
if (!root || !(resolve(root).startsWith('/private/tmp/huohuo-') || resolve(root) === resolve('artifacts/huohuo-plugin-phase5-private'))) throw Error('Explicit isolated acceptance root required')
const [action, artifact] = process.argv.slice(2)
const runtime = async () => JSON.parse(await readFile(join(root, 'runtime.json')))
if (action === 'stop') {
  const info = await runtime()
  // Confirm the recorded owned process is still serving its authenticated endpoint.
  const response = await fetch(info.launchUrl, { redirect: 'manual' })
  if (![302, 303].includes(response.status)) throw Error('Cannot verify current owned DSH endpoint')
  const state = JSON.parse(await readFile(join(info.instance, 'status.json')))
  process.kill(info.pid, 'SIGTERM')
  for (let n = 0; n < 150; n++) {
    try { process.kill(info.pid, 0) } catch (e) { if (e.code === 'ESRCH') {
      if (state.pid) {
        let alive = true
        for (let count = 0; count < 50; count++) { try { process.kill(state.pid, 0) } catch { alive = false; break }; await delay(100) }
        if (alive) throw Error('Owned sidecar did not exit')
      }
      try { await access(join(info.instance, 'runtime-owner.lock')); throw Error('Runtime lock remains') } catch (failure) { if (failure.code !== 'ENOENT') throw failure }
      await writeFile(join(root, 'stop-evidence.json'), JSON.stringify({ passed: true, host: info.pid, sidecar: state.pid, lock_released: true, checkedAt: new Date().toISOString() }), { mode: 0o600 })
      console.log('Owned DSH and sidecar stopped; lock released, data retained'); process.exit(0) } throw e }
    await delay(100)
  }
  throw Error('DSH did not stop within 15 seconds')
} else if (action === 'install' || action === 'remove') {
  const report = artifact ? { tarball: resolve(artifact) } : JSON.parse(await readFile('artifacts/dsh-plugin/package-report.json'))
  if (action === 'install') {
    const bytes = await readFile(report.tarball)
    const sha = createHash('sha256').update(bytes).digest('hex')
    if (report.sha256 && report.sha256 !== sha) throw Error('Artifact digest mismatch')
    await mkdir(join(root, 'packages'), { recursive: true, mode: 0o700 })
    report.tarball = join(root, 'packages', sha.slice(0, 16) + '.tgz')
    await writeFile(report.tarball, bytes, { mode: 0o600 })
  }
  const child = spawn(process.execPath, [join(root, 'host/node_modules/@deepseek-ai/dsh/lib/bin.js'), 'plugin', '--profile', 'web', action === 'install' ? 'add' : 'remove', action === 'install' ? report.tarball : '@pab-iprg/huohuo-dsh'], {
    stdio: 'inherit', env: { PATH: join(root, 'tools/node_modules/.bin') + ':' + process.env.PATH, HOME: join(root, 'home'), DSH_HOME: join(root, 'dsh'), DSH_TELEMETRY_DISABLED: '1' },
  })
  child.once('exit', code => { process.exitCode = code ?? 1 })
} else throw Error('Expected stop, install or remove')
