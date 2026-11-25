import { availableMemory, constrainedMemory } from 'node:process'
import { readFile, realpath, stat, statfs } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { windowsResourceSnapshot } from '../windows.js'

export interface ResourcePolicy {
  /** Legacy catalog field, ignored for admission; retained without rewriting persisted releases. */
  minimumEffectiveMemoryBytes?: number
  startupHeadroomBytes: number; heavyJobHeadroomBytes: number
  diskReserveBytes: number; recoverySamples: number
  processTreeBudgetBytes: number; sampleIntervalMs: number; sampleMaxAgeMs: number
  observedInstallRssBytes?: number
}
export interface ResourceSample {
  /** Legacy snapshot field; no longer sampled or used. */
  effectiveMemoryBytes?: number | null; availableMemoryBytes: number | null
  pressure: 'normal' | 'high' | 'critical' | 'unknown'; sampledAt: string; adapter: string
  disks: { device: string; availableBytes: number | null; paths: string[] }[]
}
export type ResourceStatus = 'pass' | 'limited' | 'blocked' | 'unknown'
export interface DiskCost { path: string; bytes: number }
const execute = promisify(execFile)

export async function existingParent(path: string): Promise<string> {
  let current = resolve(path)
  while (true) {
    try { await stat(current); return current }
    catch (e: any) { if (e.code !== 'ENOENT') throw e }
    const parent = dirname(current)
    if (parent === current) throw new Error('没有可读取的文件系统父目录')
    current = parent
  }
}

/** libuv's process availability already includes cgroup limits and usage. Host
 * MemAvailable may only reduce it, never turn a missing process probe into pass. */
export function linuxAvailableMemory(processAvailable: number | null, meminfo: string): number | null {
  if (processAvailable === null || !Number.isSafeInteger(processAvailable) || processAvailable <= 0) return null
  const match = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo)
  if (!match) return processAvailable
  const hostAvailable = Number(match[1]) * 1024
  return Number.isSafeInteger(hostAvailable) && hostAvailable >= 0
    ? Math.min(processAvailable, hostAvailable) : null
}

/** Darwin's free pages alone exclude reclaimable file cache. Only use this
 * headroom estimate while the kernel reports normal pressure. Never add anonymous,
 * compressed or all inactive pages, or override a process-specific memory limit.
 * XNU host.c exposes pageable external pages and includes speculative pages in
 * free_count; subtract speculative defensively and use max to avoid overlap with
 * purgeable pages. This is an estimate, not a guaranteed allocation budget. */
export function darwinAvailableMemory(processAvailable: number | null,
  pressure: ResourceSample['pressure'], vmstat: string, constrained = false): number | null {
  if (processAvailable === null || !Number.isSafeInteger(processAvailable) || processAvailable <= 0) return null
  if (pressure !== 'normal' || constrained) return processAvailable
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmstat)?.[1])
  const counts = ['Pages free', 'Pages purgeable', 'Pages speculative', 'File-backed pages'].map(label =>
    Number(new RegExp(`^${label}:\\s+(\\d+)\\.\\s*$`, 'm').exec(vmstat)?.[1]))
  if (![pageSize, ...counts].every(Number.isSafeInteger) || pageSize <= 0 || counts.some(n => n < 0)) return processAvailable
  const [free, purgeable, speculative, fileBacked] = counts
  const estimate = pageSize * (free + Math.max(purgeable, Math.max(0, fileBacked - speculative)))
  if (!Number.isSafeInteger(estimate) || estimate < 0) return processAvailable
  return Math.max(processAvailable, estimate)
}

export async function sampleResources(paths: string[]): Promise<ResourceSample> {
  let adapter = `${process.platform}/${process.arch}/node-${process.versions.node}`
  const limit = constrainedMemory()
  let availableMemoryBytes: number | null = null
  let pressure: ResourceSample['pressure'] = 'unknown'
  try { availableMemoryBytes = availableMemory(); if (!(availableMemoryBytes > 0)) availableMemoryBytes = null } catch {}
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execute('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 })
      pressure = ({ 1: 'normal', 2: 'high', 4: 'critical' } as const)[Number(stdout.trim()) as 1 | 2 | 4] ?? 'unknown'
    } catch {}
    if (pressure === 'normal' && availableMemoryBytes !== null) {
      try {
        const { stdout } = await execute('/usr/bin/vm_stat', [], { timeout: 2000 })
        availableMemoryBytes = darwinAvailableMemory(availableMemoryBytes, pressure, stdout, limit > 0)
      } catch {}
    }
  } else if (process.platform === 'linux') {
    try {
      const info = await readFile('/proc/meminfo', 'utf8')
      // Do not assume the process lives at the cgroup mount root: systemd
      // sessions and containers use nested paths, already handled by libuv.
      availableMemoryBytes = linuxAvailableMemory(availableMemoryBytes, info)
      try {
        const psi = await readFile('/proc/pressure/memory', 'utf8')
        const full = /^full avg10=(\d+(?:\.\d+)?)(?: |$)/m.exec(psi)
        if (full) pressure = Number(full[1]) > 0 ? 'high' : 'normal'
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          // No capacity ratio: admission uses the absolute available-memory budget.
          pressure = availableMemoryBytes === null ? 'unknown' : 'normal'
          adapter += '/memavailable'
        }
      }
    } catch {}
  }
  if (process.platform === 'win32') {
    try {
      const snapshot = await windowsResourceSnapshot()
      availableMemoryBytes = availableMemoryBytes === null ? null : Math.min(availableMemoryBytes, snapshot.availableBytes)
      // No capacity ratio: admission uses the absolute available-memory budget.
      pressure = availableMemoryBytes === null ? 'unknown' : 'normal'
    } catch { pressure = 'unknown' }
  }

  const disks: ResourceSample['disks'] = []
  for (const path of [...new Set(paths.map(p => resolve(p)))]) {
    try {
      const parent = await realpath(await existingParent(path))
      const [meta, space] = await Promise.all([stat(parent), statfs(parent, { bigint: true })])
      const device = String(meta.dev)
      const bytes = space.bavail * space.bsize
      const availableBytes = bytes >= 0n && bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bytes) : null
      const disk = disks.find(d => d.device === device)
      if (disk) { disk.paths.push(path); disk.availableBytes = disk.availableBytes === null || availableBytes === null ? null : Math.min(disk.availableBytes, availableBytes) }
      else disks.push({ device, availableBytes, paths: [path] })
    } catch { disks.push({ device: `unknown:${path}`, availableBytes: null, paths: [path] }) }
  }
  return { availableMemoryBytes, pressure, disks, sampledAt: new Date().toISOString(), adapter }
}

export function diskBudgets(sample: ResourceSample, costs: DiskCost[], reserve: number) {
  const budgets = new Map<string, { device: string; availableBytes: number | null; requiredBytes: number }>()
  for (const cost of costs) {
    const candidates = sample.disks.flatMap(d => d.paths.map(path => ({ disk: d, path })))
      .filter(({ path }) => cost.path === path || cost.path.startsWith(path.endsWith(sep) ? path : path + sep))
      .sort((a, b) => b.path.length - a.path.length)
    const disk = candidates[0]?.disk
    const device = disk?.device ?? `unknown:${cost.path}`
    const budget = budgets.get(device) ?? { device, availableBytes: disk?.availableBytes ?? null, requiredBytes: reserve }
    budget.requiredBytes += cost.bytes
    budgets.set(device, budget)
  }
  return [...budgets.values()]
}

export function evaluateResources(sample: ResourceSample, policy: ResourcePolicy, costs: DiskCost[]) {
  const reasons: string[] = []
  let blocked = false, unknown = false, limited = false
  if (sample.availableMemoryBytes === null) { unknown = true; reasons.push('关键内存探针未知') }
  const needed = policy.startupHeadroomBytes
  if (sample.availableMemoryBytes !== null && sample.availableMemoryBytes < needed) { blocked = true; reasons.push(`当前可用内存 ${Math.floor(sample.availableMemoryBytes / 2 ** 20)} MiB，安装建议预留 ${Math.ceil(needed / 2 ** 20)} MiB。`) }
  if (sample.pressure === 'critical') { blocked = true; reasons.push('系统内存压力严重') }
  const disks = diskBudgets(sample, costs, policy.diskReserveBytes)
  for (const disk of disks) {
    if (disk.availableBytes === null) { unknown = true; reasons.push(`文件系统可用空间未知：${disk.device}`) }
    else if (disk.availableBytes < disk.requiredBytes) {
      blocked = true
      const available = (disk.availableBytes / 1e9).toFixed(2)
      const required = (disk.requiredBytes / 1e9).toFixed(2)
      const missing = (Math.ceil((disk.requiredBytes - disk.availableBytes) / 1e7) / 100).toFixed(2)
      reasons.push(`磁盘空间不足：剩余 ${available} GB，需要 ${required} GB。建议再腾出 ${missing} GB。`)
    }
  }
  if (sample.pressure === 'high' || sample.pressure === 'unknown') { limited = true; reasons.push(sample.pressure === 'high' ? '当前内存比较紧张，可以先关闭暂时不用的应用。' : '暂时无法确认内存压力。') }
  const status: ResourceStatus = blocked ? 'blocked' : unknown ? 'unknown' : limited ? 'limited' : 'pass'
  return { status, reasons, disks, sample, policy }
}
