import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { prepareEnvironment, pipProgressRunner, DependencySourceError } from '../distribution/plugin-environment.js'
import { PreparationTracker } from '../product/dsh-plugin/preparation-progress.js'

// Actual pip + HTTP transport, isolated venv and synthetic wheel; no public index
// or real business/model service is used by this regression test.
test('real pip recovers from a short HTTP body through preparation fallback and reuses the verified environment', { timeout: 90000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-pip-recovery-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = join(root, 'package'); await mkdir(pkg)
  const python = process.env.HUOHUO_TEST_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')
  const wheelName = 'huohuo_fixture-1.0-py3-none-any.whl'
  const wheelPath = join(root, wheelName)
  const made = spawnSync(python, ['-c', `import sys,zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
 z.writestr('huohuo_fixture.py', 'value = 1\\n' + '#' * 100000)
 z.writestr('huohuo_fixture-1.0.dist-info/METADATA', 'Metadata-Version: 2.1\\nName: huohuo-fixture\\nVersion: 1.0\\n')
 z.writestr('huohuo_fixture-1.0.dist-info/WHEEL', 'Wheel-Version: 1.0\\nGenerator: fixture\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
 z.writestr('huohuo_fixture-1.0.dist-info/RECORD', '')
print(sys.version.split()[0])`, wheelPath], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const wheel = await readFile(wheelPath)
  const hash = createHash('sha256').update(wheel).digest('hex')
  await writeFile(join(pkg, 'requirements.lock'), `huohuo-fixture==1.0 --hash=sha256:${hash}\n`)
  await writeFile(join(pkg, 'build-requirements.lock'), '# no build dependencies for this wheel\n')
  const requests: string[] = []
  let corrupt = false
  const server = createServer((req, res) => {
    requests.push(req.url!)
    if (req.url!.endsWith('.whl')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': wheel.length, 'Cache-Control': 'public,max-age=600' })
      res.end(corrupt ? Buffer.alloc(wheel.length, 120) : req.url!.startsWith('/short/') ? wheel.subarray(0, 32768) : wheel)
    } else if (req.url!.endsWith('/huohuo-fixture/')) {
      const source = req.url!.startsWith('/short/') ? 'short' : 'healthy'
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end(`<a href="/${source}/${wheelName}#sha256=${hash}">${wheelName}</a>`)
    } else { res.writeHead(404); res.end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  const port = (server.address() as { port: number }).port
  const tracker = new PreparationTracker('huohuo-fixture==1.0')
  const attempts: string[][] = []
  const run = async (cmd: string, args: string[], onStdout?: (chunk: string) => void) => {
    // This fixture exercises the real dependency/transport path. The product
    // import probe is replaced with its synthetic installed module counterpart.
    if (args[1]?.startsWith('import ssl,sqlite3')) args = ['-c', 'import huohuo_fixture; assert huohuo_fixture.value == 1']
    if (args[1] === pipProgressRunner) {
      attempts.push([...args]); tracker.begin()
      args = [...args]
      const index = args.indexOf('--index-url') + 1
      args[index] = `http://127.0.0.1:${port}/${args[index] === 'https://pypi.org/simple' ? 'short' : 'healthy'}/simple`
      args[args.indexOf('--timeout') + 1] = '2'
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(cmd, args, { env: { ...process.env, PIP_CONFIG_FILE: process.platform === 'win32' ? 'NUL' : '/dev/null', NO_PROXY: '127.0.0.1,localhost' }, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', chunk => { output += chunk; onStdout?.(String(chunk)); tracker.feed(String(chunk), 'stdout') })
      child.stderr.on('data', chunk => { output += chunk; tracker.feed(String(chunk), 'stderr') })
      child.once('error', reject)
      child.once('close', code => {
        tracker.finish()
        if (code === 0) return resolve()
        const reason = tracker.detail.failure
        reject(reason === 'incomplete-download' || reason === 'network' || reason === 'missing-distribution'
          ? new DependencySourceError(reason, output) : Error(output))
      })
    })
  }
  const options = { root, packageDirectory: pkg, signal: new AbortController().signal, command: run,
    disk: async () => {}, progress: async () => {}, discover: async () => ({ executable: python, version: made.stdout.trim(), checked: [] }) }
  const result = await prepareEnvironment(options)
  assert.equal(attempts.length, 2, 'skip the empty build lock; install only the truncated and recovered wheel attempts')
  assert.ok(attempts.every(args => args[args.indexOf('-r') + 1] === join(pkg, 'requirements.lock')), 'an empty build lock must not invoke pip install')
  assert.ok(attempts.at(-1)!.includes('--no-cache-dir'))
  assert.ok(attempts.every(args => args.includes('--require-hashes')))
  assert.ok(requests.includes(`/short/${wheelName}`))
  assert.ok(requests.includes(`/healthy/${wheelName}`))
  assert.ok(JSON.parse(await readFile(join(root, 'environments', result.environment, 'complete.json'), 'utf8')).key)
  const before = requests.length
  assert.deepEqual(await prepareEnvironment(options), result)
  assert.equal(requests.length, before, 'verified environment reuse must not download again')
  corrupt = true
  const rejectedRoot = join(root, 'bad-hash'); await mkdir(rejectedRoot)
  const priorAttempts = attempts.length
  await assert.rejects(prepareEnvironment({ ...options, root: rejectedRoot }), /HASHES/)
  assert.equal(attempts.length - priorAttempts, 1, 'full-length checksum mismatch must stop after its only installation attempt without switching sources')
  assert.equal(tracker.detail.failure, 'integrity')
})
