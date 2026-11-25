import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, cp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { selectDshHost } from '../distribution/dsh-host.js'

test('DSH 同版实际依赖匹配才复用；同版传递依赖变化、缺失宿主及非固定 bin 回退专用装配', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'huohuo-host-')))
  try {
    const managed = join(root, 'managed'), external = join(root, 'external')
    for (const location of [managed, external]) {
      const host = join(location, 'node_modules/@deepseek-ai/dsh')
      await mkdir(join(host, 'lib'), { recursive: true })
      await writeFile(join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.1-rc.2', dependencies: { dependency: '1.0.0' } }))
      await writeFile(join(host, 'lib/bin.js'), 'controlled-host')
      await writeFile(join(host, 'lib/other.js'), 'not-the-bin')
    }
    await mkdir(join(root, 'node_modules/dependency'), { recursive: true })
    await writeFile(join(root, 'node_modules/dependency/package.json'), JSON.stringify({ name: 'dependency', version: '1.0.0' }))
    await writeFile(join(root, 'node_modules/dependency/index.js'), 'same-implementation')
    const original = join(external, 'dsh-home/credentials.json')
    await mkdir(join(external, 'dsh-home')); await writeFile(original, 'do-not-copy-or-change')
    const bin = join(external, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
    const saved = { format: 1 as const, mode: 'reused' as const, bin, assemblySha256: 'a'.repeat(64), reason: 'fixture' }
    const compatible = await selectDshHost(managed, 'b'.repeat(64), saved)
    assert.equal(compatible.mode, 'reused'); assert.equal(compatible.bin, bin)
    assert.equal(await readFile(original, 'utf8'), 'do-not-copy-or-change')
    const wrongBin = await selectDshHost(managed, 'b'.repeat(64), { ...saved, bin: join(external, 'node_modules/@deepseek-ai/dsh/lib/other.js') })
    assert.equal(wrongBin.mode, 'managed')
    await cp(join(root, 'node_modules/dependency'), join(external, 'node_modules/dependency'), { recursive: true })
    assert.equal((await selectDshHost(managed, 'b'.repeat(64), saved)).mode, 'managed', '同版同字节但模块身份不同不能复用')
    await writeFile(join(external, 'node_modules/dependency/index.js'), 'changed-with-same-version')
    const changed = await selectDshHost(managed, 'b'.repeat(64), saved)
    assert.equal(changed.mode, 'managed'); assert.equal(changed.assemblySha256, 'b'.repeat(64))
    await rm(bin)
    assert.equal((await selectDshHost(managed, 'b'.repeat(64), saved)).mode, 'managed')
    assert.equal(await readFile(original, 'utf8'), 'do-not-copy-or-change')
  } finally { await rm(root, { recursive: true, force: true }) }
})
