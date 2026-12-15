import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { resolvePython } from '../runtime/python.mjs'

// Build-time only. Both the preview UI and the shipped plugin can download without a server route.
export async function strategyDownloads() {
  const python = await resolvePython()
  const builder = fileURLToPath(new URL('./build-strategy-kit.py', import.meta.url))
  const { stdout } = await promisify(execFile)(python.executable, [
    '-B',
    '-S',
    '-X',
    'utf8',
    builder,
  ])
  return { __HUOHUO_STRATEGY_DOWNLOADS__: stdout.trim() }
}
