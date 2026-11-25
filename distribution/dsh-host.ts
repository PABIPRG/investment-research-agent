import { readFile, realpath, access } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { directoryDigest } from './assembly-digest.js'

async function packageLocation(name: string, from: string): Promise<string> {
  for (const path of createRequire(join(from, 'package.json')).resolve.paths(name) ?? []) {
    try { const root = await realpath(join(path, name)); await access(join(root, 'package.json')); return root }
    catch (error: any) { if (error.code !== 'ENOENT') throw error }
  }
  throw new Error(`必要模块缺失：${name}`)
}

async function packageRootForBin(bin: string): Promise<string> {
  let path = dirname(await realpath(bin))
  while (true) {
    try { if (JSON.parse(await readFile(join(path, 'package.json'), 'utf8')).name === '@deepseek-ai/dsh') return path }
    catch (error: any) { if (error.code !== 'ENOENT') throw error }
    const parent = dirname(path)
    if (parent === path) throw new Error('不是可核验的 DSH npm 安装')
    path = parent
  }
}

/** Compare actual production dependency resolution and bytes; a matching version string is insufficient. */
export async function compareHostAssembly(expectedRoot: string, candidateRoot: string): Promise<string> {
  expectedRoot = await realpath(expectedRoot); candidateRoot = await realpath(candidateRoot)
  const seen = new Set<string>(), digests: string[] = []
  const queue: [string, string][] = [[expectedRoot, candidateRoot]]
  while (queue.length) {
    const [expected, actual] = queue.shift()!
    const key = expected + '\0' + actual
    if (seen.has(key)) continue
    seen.add(key)
    if (seen.size > 2000) throw new Error('DSH 依赖图超出已支持范围')
    const manifest = JSON.parse(await readFile(join(expected, 'package.json'), 'utf8'))
    if ((expected !== expectedRoot || actual !== candidateRoot) && expected !== actual) throw new Error(`DSH 运行时模块身份不一致：${manifest.name}`)
    const [a, b] = await Promise.all([directoryDigest(expected, ['']), directoryDigest(actual, [''])])
    if (a !== b) throw new Error(`DSH 实际模块字节或依赖装配不匹配：${manifest.name}`)
    digests.push(`${manifest.name}@${manifest.version}:${a}`)
    const optional = { ...manifest.optionalDependencies,
      ...Object.fromEntries(Object.entries(manifest.peerDependenciesMeta ?? {}).filter(([,meta]: [string,any]) => meta.optional).map(([name]) => [name, true])) }
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...optional }).sort()) {
      const locations = await Promise.allSettled([packageLocation(name, expected), packageLocation(name, actual)])
      if (locations.every(r => r.status === 'rejected') && name in optional) continue
      if (locations.some(r => r.status === 'rejected')) throw new Error('DSH 必要依赖解析不兼容')
      queue.push([(locations[0] as PromiseFulfilledResult<string>).value, (locations[1] as PromiseFulfilledResult<string>).value])
    }
  }
  return createHash('sha256').update(digests.sort().join('\n')).digest('hex')
}

export interface HostBinding { format: 1; mode: 'reused' | 'managed'; bin: string; assemblySha256: string; reason: string;
  profiles?: { chat: string; worker: string; strategy: string } }
export async function selectDshHost(runtime: string, assemblySha256: string, saved?: HostBinding): Promise<HostBinding> {
  const expected = await packageLocation('@deepseek-ai/dsh', runtime)
  const managed = await realpath(join(expected, 'lib/bin.js'))
  const candidates = saved ? (saved.mode === 'reused' ? [saved.bin] : []) : process.env.HUOHUO_DSH_BIN
    ? [resolve(process.env.HUOHUO_DSH_BIN)] : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(path => join(path, 'dsh'))
  let reason = '未发现已验证的外部 DSH；使用火火专用固定装配'
  for (const path of candidates) {
    try {
      const bin = await realpath(path)
      if (bin === managed) continue
      const root = await packageRootForBin(bin)
      if (await realpath(join(root, 'lib/bin.js')) !== bin) throw new Error('DSH 可执行入口不是固定装配声明的文件')
      const graph = await compareHostAssembly(expected, root)
      return { format: 1, mode: 'reused', bin, assemblySha256: graph, reason: '实际依赖图与模块字节匹配；仅复用程序，DSH_HOME 保持独立' }
    } catch (error: any) { if (error.code !== 'ENOENT') reason = '外部 DSH 缺失、模块字节或进程内模块身份不兼容；使用 Profile 专用固定装配' }
  }
  return { format: 1, mode: 'managed', bin: managed, assemblySha256, reason }
}
