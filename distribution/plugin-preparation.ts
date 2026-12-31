import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { interruptProcessTree } from './processes.js'
import { DependencySourceError, type Command } from './plugin-environment.js'
import type { PluginLogs } from './plugin-storage.js'
import {
  PreparationTracker,
  preparationFailure,
  preparationStepTimeoutMs,
  pipLocalStepStalled,
} from '../product/dsh-plugin/preparation-progress.js'

export function pythonSettings() {
  return {
    explicitPython: process.env.HUOHUO_PLUGIN_BASE_PYTHON,
    managed: process.env.HUOHUO_PLUGIN_MANAGED_PYTHON === '1',
    pipIndex: process.env.HUOHUO_PLUGIN_PIP_INDEX,
  }
}

export async function preparationTracker(directory: string) {
  return new PreparationTracker(
    (await readFile(join(directory, 'requirements.lock'), 'utf8')) +
      '\n' +
      (await readFile(join(directory, 'build-requirements.lock'), 'utf8')),
  )
}

/** Both the CLI and DSH own their preparation children until exit, including cancellation. */
export function preparationCommand({
  root,
  packageDirectory,
  signal,
  tracker,
  logs,
  publish,
}: {
  root: string
  packageDirectory: string
  signal: AbortSignal
  tracker: PreparationTracker
  logs: PluginLogs
  publish: () => void
}): Command {
  return async (command, args, onStdout, pipInstall) => {
    signal.throwIfAborted()
    tracker.begin()
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [join(packageDirectory, 'runtime/plugin-command.mjs'), command, ...args],
        {
          cwd: root,
          detached: process.platform !== 'win32',
          env: {
            PATH: process.env.PATH,
            HOME: root,
            TMPDIR: process.env.TMPDIR,
            SystemRoot: process.env.SystemRoot,
            PYTHONPATH: join(packageDirectory, 'sidecar'),
            PYTHONDONTWRITEBYTECODE: '1',
            PYTHONUTF8: '1',
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      )
      const abort = () => {
        if (kill) return
        interruptProcessTree(child, 'SIGTERM')
        kill = setTimeout(() => interruptProcessTree(child, 'SIGKILL'), 2000)
      }
      let kill: ReturnType<typeof setTimeout> | undefined
      let timedOut = false
      const expire = () => {
        timedOut = true
        abort()
      }
      const timeout = pipInstall ? undefined : setTimeout(expire, preparationStepTimeoutMs)
      publish()
      const progressTimer = setInterval(() => {
        if (pipInstall && pipLocalStepStalled(tracker.detail)) expire()
        publish()
      }, 1000)
      signal.addEventListener('abort', abort, { once: true })
      const cleanup = () => {
        clearTimeout(timeout)
        clearTimeout(kill)
        clearInterval(progressTimer)
        signal.removeEventListener('abort', abort)
      }
      for (const stream of ['stdout', 'stderr'] as const) {
        child[stream]!.setEncoding('utf8')
        child[stream]!.on('data', (data: string) => {
          if (stream === 'stdout') onStdout?.(data)
          tracker.feed(data, stream)
          void logs.append('prepare.log', data).catch(() => {})
        })
      }
      child.once('error', (error) => {
        cleanup()
        reject(error)
      })
      child.once('close', (code) => {
        tracker.finish()
        if (pipInstall && code === 0 && !timedOut && !signal.aborted) tracker.commitDependencies()
        publish()
        cleanup()
        if (signal.aborted) return reject(signal.reason)
        if (code === 0 && !timedOut) return resolve()
        const detail = tracker.detail
        const message = preparationFailure(detail, timedOut)
        if (
          pipInstall &&
          !timedOut &&
          (detail?.failure === 'network' ||
            detail?.failure === 'missing-distribution' ||
            detail?.failure === 'incomplete-download')
        ) {
          return reject(new DependencySourceError(detail.failure, message))
        }
        reject(Error(message))
      })
    })
  }
}
