import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, rename, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dependencyContractRunner, dependencyReuseRunner } from '../distribution/dependency-reuse.js'

const base = process.platform === 'win32' ? 'python' : 'python3'
function run(python: string, args: string[]) {
  const result = spawnSync(python, args, { encoding: 'utf8', env: { ...process.env, PYTHONPATH: '', PYTHONDONTWRITEBYTECODE: '1' } })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
test('reuse contract ignores formatting, hash order and inactive platform pins, but retains active artifact changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-reuse-contract-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const lock = join(root, 'requirements.lock')
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  await writeFile(lock, `demo_pkg==1.0 --hash=sha256:${a} --hash=sha256:${b}\n`)
  const initial = JSON.parse(run(base, ['-c', dependencyContractRunner, lock]))
  await writeFile(lock, ['# a new release', 'demo-pkg==1.0.0 ' + String.fromCharCode(92), `    --hash=sha256:${b} ` + String.fromCharCode(92), `    --hash=sha256:${a}`, `foreign==2 ; python_version < '3' --hash=sha256:${a}`, ''].join('\n'))
  assert.deepEqual(JSON.parse(run(base, ['-c', dependencyContractRunner, lock])), initial)
  await writeFile(lock, `demo_pkg==1.0 --hash=sha256:${b}\n`)
  assert.notDeepEqual(JSON.parse(run(base, ['-c', dependencyContractRunner, lock])), initial)
})

test('verified dependencies and entry points are independent of the previous environment; unsafe files fall back to installation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-reuse-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source'), target = join(root, 'target')
  for (const env of [source, target]) run(base, ['-m', 'venv', env])
  const executable = (env: string) => join(env, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const site = run(executable(source), ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'])
  const scriptDir = process.platform === 'win32' ? 'Scripts' : 'bin'
  async function distribution(name: string, options: { corrupt?: boolean; pth?: boolean } = {}) {
    const info = `${name}-1.0.dist-info`
    const content: Record<string, string> = {
      [`${name}.py`]: 'import sys\ndef main():\n print(sys.prefix)\nvalue = 42\n',
      [`${info}/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: 1.0\n`,
      [`${info}/WHEEL`]: 'Wheel-Version: 1.0\nTag: py3-none-any\n',
      [`${info}/entry_points.txt`]: `[console_scripts]\n${name} = ${name}:main\n`,
    }
    if (options.pth) content[`${name}.pth`] = 'import unsafe\n'
    // Let pip's script writer create a real platform-specific console entry point.
    const scripts = JSON.parse(run(executable(source), ['-c', `import json\nfrom pip._vendor.distlib.scripts import ScriptMaker\nm=ScriptMaker(None, ${JSON.stringify(join(source, scriptDir))})\nm.variants={''}\nprint(json.dumps(m.make('${name} = ${name}:main')))`])) as string[]
    const records: string[] = []
    for (const [path, data] of Object.entries(content)) {
      await mkdir(join(site, path, '..'), { recursive: true })
      await writeFile(join(site, path), data)
      records.push(`${path},sha256=${createHash('sha256').update(data).digest('base64url')},${Buffer.byteLength(data)}`)
    }
    for (const path of scripts) {
      const data = await readFile(path)
      const rel = run(base, ['-c', 'import os,sys; print(os.path.relpath(os.path.realpath(sys.argv[1]),os.path.realpath(sys.argv[2])))', path, site])
      records.push(`${rel},sha256=${createHash('sha256').update(data).digest('base64url')},${data.length}`)
    }
    records.push(`${info}/RECORD,,`)
    await writeFile(join(site, info, 'RECORD'), records.join('\n') + '\n')
    if (options.corrupt) await writeFile(join(site, name + '.py'), 'value = 666\n')
  }
  await distribution('reuse_demo')
  await distribution('broken_demo', { corrupt: true })
  await distribution('unsafe_demo', { pth: true })
  const copied = JSON.parse(run(executable(target), ['-c', dependencyReuseRunner, source, JSON.stringify(['reuse-demo', 'broken-demo', 'unsafe-demo'])]))
  assert.deepEqual(copied, ['reuse-demo'])
  const original = await readFile(join(site, 'reuse_demo.py'))
  await rename(source, source + '-offline')
  assert.equal(run(executable(target), ['-c', 'import reuse_demo; print(reuse_demo.value)']), '42')
  assert.equal(await realpath(run(join(target, scriptDir, process.platform === 'win32' ? 'reuse_demo.exe' : 'reuse_demo'), [])), await realpath(target))
  const targetSite = run(executable(target), ['-c', 'import sysconfig; print(sysconfig.get_path("purelib"))'])
  await writeFile(join(targetSite, 'reuse_demo.py'), 'value = 99\n')
  assert.deepEqual(await readFile(join(site.replace(source, source + '-offline'), 'reuse_demo.py')), original)
})
