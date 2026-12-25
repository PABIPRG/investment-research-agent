import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FileSystem, type FsTarget, type FsVersion } from '@deepseek-ai/dsh-fs'
import { approveEscalation, type SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import * as nativeFileTools from '@deepseek-ai/dsh-tool-fs'
import * as nativePresent from '@deepseek-ai/dsh-tool-present'
import { SubprocessRuntime, SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import type {
  ToolDefinition,
  ToolDispatchExecution,
  ToolExecutionResult,
} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-user-approval'

declare module '@deepseek-ai/cordis' {
  interface Context {
    huohuoFiles: WorkspaceFiles
  }
}

type FileCall = {
  root: FsTarget
  paths: Set<string>
  external: Map<string, FsVersion | undefined>
  approvedWrite?: SandboxExecutionPolicy['mode']
}
const operations = new Map([
  ['read', '读取'],
  ['read_image', '读取图片'],
  ['write', '写入'],
  ['edit', '编辑'],
  ['present', '交付'],
])

// DSH may store a workspace's main directory on its default environment.
// Follow the same source as session creation, including environment changes.
function registeredRoot(
  registry: {
    list(): readonly { path?: string; defaultEnvironmentId?: string }[]
    environments?: { mainDirectory(id: string): string | undefined }
  },
  path: string,
) {
  if (typeof registry.list !== 'function') return false
  return registry.list().some((workspace) => {
    const id = workspace.defaultEnvironmentId
    return (id === undefined ? workspace.path : registry.environments?.mainDirectory?.(id)) === path
  })
}

export const isResearchPath = (path: string) =>
  /(?:^|[/\\])\.huohuo-deliverables(?:[/\\]|$)/i.test(path)

// The published plugin puts this module at its root as files.js. Source builds
// also keep user workspaces under the checkout, outside the code directories.
const modulePath = fileURLToPath(import.meta.url)
const packaged = basename(modulePath) === 'files.js'
const productRoot = packaged ? dirname(modulePath) : resolve(dirname(modulePath), '../../..')
function isProductPath(path: string) {
  if (/(?:^|[/\\])node_modules[/\\]@pab-iprg[/\\]huohuo-dsh(?:[/\\]|$)/i.test(path)) return true
  const local = relative(productRoot, path)
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) return false
  if (packaged || !local) return true
  return (
    /^(?:lib|product|sidecar|packages|scripts|node_modules|runtime|distribution)(?:[/\\]|$)/i.test(
      local,
    ) ||
    /^(?:README(?:\.en)?\.md|package(?:-lock)?\.json|component-release\.json|python-catalog\.json)$/i.test(
      local,
    )
  )
}

function denied(reason = '文件不在本次授权范围内'): never {
  throw new FsError(reason, 'FS_SANDBOX_DENIED')
}

function pathsOf(exec: ToolDispatchExecution) {
  const args = exec.arguments as { file_path?: unknown; files?: { path?: unknown }[] }
  const values =
    exec.name === 'present' && Array.isArray(args?.files)
      ? args.files.map((file) => file?.path)
      : [args?.file_path]
  if (
    !values.length ||
    !values.every(
      (item): item is string =>
        typeof item === 'string' &&
        !!item.trim() &&
        !/[\0-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(item),
    )
  )
    denied('需要有效的文件路径')
  return values
}

/** Adapt only the filesystem used by the named Cordis consumers. The host
 * retains file formats, observation/version checks, writes and event handling. */
function filesystemView(fs: FileSystem | undefined, overrides: Partial<FileSystem>): FileSystem {
  return new Proxy({} as FileSystem, {
    get(_target, key) {
      if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key)
      if (!fs) return undefined
      const value = Reflect.get(fs, key)
      return typeof value === 'function' ? value.bind(fs) : value
    },
  })
}

export class WorkspaceFiles {
  private readonly active = new AsyncLocalStorage<FileCall>()
  // Web preview grants are exact versions, never tool grants. In-memory only.
  private readonly presented = new Map<string, FsVersion>()

  constructor(readonly fs: FileSystem) {}

  private key(root: FsTarget, target: FsTarget) {
    return JSON.stringify([root.targetKey, target.targetKey])
  }

  private ordinary(target: FsTarget) {
    const physical = this.fs.processPath(target)
    if (isResearchPath(target.displayPath) || isResearchPath(physical))
      denied('研究成果请从原交付卡片或 read_research_file 获取')
    if (isProductPath(target.displayPath) || isProductPath(physical))
      denied('文件工具不能访问火火安装文件和程序源码。请按业务工具回执处理，停止查找程序文件。')
    return target
  }

  async dispatch(
    ctx: Context,
    exec: ToolDispatchExecution,
    next: () => Promise<ToolExecutionResult>,
  ) {
    const operation = operations.get(exec.name)
    if (!operation) return next()
    const { agent, signal } = exec
    if (!agent) denied('文件操作需要当前会话')
    const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
    // Earlier hosts resolve file tools against the immutable session header.
    // Never substitute the process directory or a different sandbox root.
    const directory = ctx.get('workingDirectory')
    const cwd = directory ? await directory.ensure(agent, signal) : agent.session.header.cwd
    if (!cwd || !isAbsolute(cwd)) denied('无法确认会话工作目录')
    const root = await this.fs.resolve(policy.workspaceRoot, { signal })
    if (!directory && (await this.fs.resolve(cwd, { signal })).targetKey !== root.targetKey)
      denied('会话工作目录与沙箱不一致')
    const targets = await Promise.all(
      pathsOf(exec).map(async (path) =>
        this.ordinary(await this.fs.resolve(path, { cwd, signal })),
      ),
    )
    const call: FileCall = {
      root,
      paths: new Set(targets.map((t) => t.targetKey)),
      external: new Map(),
    }
    const external = targets.filter((t) => !this.fs.contains(root, t))
    const mutation = exec.name === 'write' || exec.name === 'edit'
    if (external.length) {
      const args = exec.arguments as { sandbox_permissions?: unknown; justification?: unknown }
      if (mutation && (args.sandbox_permissions !== undefined || args.justification !== undefined))
        denied('请省略手动提权参数，由火火按实际路径发起单次授权。')
      // Pin identity and version without reading content. A new file must
      // remain absent until approval. Never display approval text from the model.
      for (const file of external) {
        const info = await this.fs.stat(file, signal)
        if (!mutation && info?.type === 'directory')
          denied('请指定要读取或交付的具体文件，文件工具不能列出目录。')
        call.external.set(file.targetKey, info?.version)
      }
      const paths = external.map((t) => JSON.stringify(this.fs.processPath(t))).join('、')
      const detail =
        exec.name === 'present'
          ? '，并允许此工作区在本次运行期间预览和下载这一版本'
          : mutation
            ? '，修改前后内容可能显示在本次变更记录中'
            : ''
      const reason = '允许本次' + operation + '工作区外的文件 ' + paths + detail + '？'
      const request = { agent, toolName: exec.name, callId: exec.callId, signal }
      if (mutation && policy.mode !== 'danger-full-access') {
        call.approvedWrite = await approveEscalation(
          {
            requestedMode: 'danger-full-access',
            effectiveMode: policy.mode,
            justification: reason,
            subject: 'operation',
          },
          { ...request, approver: ctx.approval },
        )
      } else {
        const outcome = await ctx.approval.request({ ...request, reason })
        if (outcome !== 'allowed-once') denied('未获得本次工作区外文件授权，请停止操作。')
      }
      for (const target of external) await this.validateExternal(call, target, signal)
    }
    signal.throwIfAborted()
    const result = await this.active.run(call, next)
    if (exec.name === 'present' && !result.isError && !signal.aborted) {
      for (const target of external) {
        const info = await this.fs.stat(target, signal).catch(() => undefined)
        if (info?.type === 'file' && call.external.get(target.targetKey) === info.version)
          this.presented.set(this.key(root, target), info.version)
      }
    }
    return result
  }

  private async validateExternal(call: FileCall, target: FsTarget, signal?: AbortSignal) {
    if (!call.external.has(target.targetKey)) return
    const current = await this.fs.resolve(target.displayPath, { signal })
    if (
      current.targetKey !== target.targetKey ||
      (await this.fs.stat(current, signal))?.version !== call.external.get(target.targetKey)
    )
      denied('授权期间文件已改变，请重新确认')
  }

  /** Both lstat (present) and resolve are invoked by the original DSH tools.
   * Re-check the exact physical target after any user or scheduler wait. */
  tools(): FileSystem {
    const fs = this.fs
    const resolve: FileSystem['resolve'] = async (path, opts) => {
      const target = this.ordinary(await fs.resolve(path, opts))
      const call = this.active.getStore()
      if (!call?.paths.has(target.targetKey)) denied('文件目标已改变，请重新确认')
      await this.validateExternal(call, target, opts?.signal)
      return target
    }
    const approved = async (
      target: FsTarget,
      signal?: AbortSignal,
      policy?: SandboxExecutionPolicy,
    ) => {
      const current = await resolve(target.displayPath, { signal })
      if (target.targetKey !== current.targetKey) denied()
      const call = this.active.getStore()
      if (!call || !policy) denied()
      if (fs.contains(call.root, target)) return policy
      if (call.approvedWrite) return { ...policy, mode: call.approvedWrite }
      if (policy.mode !== 'danger-full-access') denied()
      return policy
    }
    return filesystemView(fs, {
      resolve,
      lstat: async (path, opts, signal) => {
        await resolve(path, { ...opts, signal })
        return fs.lstat(path, opts, signal)
      },
      writeText: async (target, content, expected, signal, policy) =>
        fs.writeText(target, content, expected, signal, await approved(target, signal, policy)),
      editText: async (target, edit, expected, signal, policy) =>
        fs.editText(target, edit, expected, signal, await approved(target, signal, policy)),
    })
  }

  async forPreview(rootPath: string, path: string, signal?: AbortSignal) {
    const root = await this.fs.resolve(rootPath, { signal })
    const target = this.ordinary(await this.fs.resolve(path, { cwd: rootPath, signal }))
    if (!this.fs.contains(root, target)) {
      const version = this.presented.get(this.key(root, target))
      if (!version || (await this.fs.stat(target, signal))?.version !== version) denied()
    }
    return target
  }

  /** The host derives cwd from the session header. Only the root identity
   * lookup has no cwd. Relative document resources and watches use the same gate. */
  preview(): FileSystem {
    const fs = this.fs
    const roots = new WeakMap<FsTarget, string>()
    // DSH can retain a target across watch events. Recheck each read and
    // each subsequent stat, including when a symlink or the file changed.
    const check = async (target: FsTarget, signal?: AbortSignal) => {
      const root = roots.get(target)
      if (!root) denied()
      const fresh = await this.forPreview(root, target.displayPath, signal)
      if (fresh.targetKey !== target.targetKey) denied()
      return root
    }
    return filesystemView(fs, {
      resolve: async (path, opts) => {
        if (!opts?.cwd) return fs.resolve(path, opts)
        const target = await this.forPreview(opts.cwd, path, opts.signal)
        roots.set(target, opts.cwd)
        return target
      },
      lstat: async (path, opts, signal) => {
        if (!opts?.cwd) denied()
        await this.forPreview(opts.cwd, path, signal)
        return fs.lstat(path, opts, signal)
      },
      stat: async (file, signal) => {
        await check(file, signal)
        return fs.stat(file, signal)
      },
      watch: async (file, changed, signal) => {
        await check(file, signal)
        return fs.watch(file, changed, signal)
      },
      listDir: async (folder, signal) => {
        const root = await fs.resolve(await check(folder, signal), { signal })
        if (!fs.contains(root, folder)) denied()
        return (await fs.listDir(folder, signal)).filter(
          ({ target }) =>
            fs.contains(root, target) &&
            !isResearchPath(target.displayPath) &&
            !isResearchPath(fs.processPath(target)),
        )
      },
      readText: async (file, signal) => {
        await check(file, signal)
        return fs.readText(file, signal)
      },
      streamText: async (file, signal) => {
        await check(file, signal)
        return fs.streamText(file, signal)
      },
      readBytes: async (file, signal, limit) => {
        await check(file, signal)
        return fs.readBytes(file, signal, limit)
      },
      readByteRange: async (file, range, signal) => {
        await check(file, signal)
        return fs.readByteRange(file, range, signal)
      },
      writeText: async () => denied(),
      editText: async () => denied(),
    })
  }

  /** DSH also uses the session controller's fs to canonicalize cwd when
   * creating a session. Only a registered directory can supply that identity.
   * The controller's /api/file route still has no grant to inspect or read files. */
  inlineMedia(registered: (path: string) => boolean = () => false): FileSystem {
    const block = async () => denied('请从所属对话的文件卡片预览')
    // No fallback to host methods, including operations added by newer DSH versions.
    return filesystemView(undefined, {
      processPath: (target) => this.fs.processPath(target),
      resolve: async (path, opts) => {
        if (opts?.cwd || !registered(path)) return block()
        const target = await this.fs.resolve(path, opts)
        if (
          this.fs.processPath(target) !== path ||
          (await this.fs.stat(target, opts?.signal))?.type !== 'directory'
        )
          return block()
        return target
      },
      stat: block,
      lstat: block,
      listDir: block,
      watch: block,
      readText: block,
      streamText: block,
      readBytes: block,
      readByteRange: block,
      writeText: block,
      editText: block,
    })
  }
}

// Only the change recorder sees this provider. Its native file-tool fallback
// retains diffs without snapshotting siblings of a workspace nested in a repo.
class FileToolChanges extends SubprocessRuntime {
  async resolveExecutable(): Promise<never> {
    throw new SubprocessExecutableNotFoundError('工作区只记录文件工具产生的修改')
  }
  async terminalEnvironment(): Promise<never> {
    return denied()
  }
  spawn(): never {
    return denied()
  }
  async spawnTerminal(): Promise<never> {
    return denied()
  }
}

// Earlier present implementations persist their literal argument. A relative
// "../" cannot identify a file in DSH's sidebar. Keep other spellings intact
// so native inline mentions still match the original write or edit.
export function legacyPresent(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(input, exec) {
      const cwd = exec.agent?.session.header.cwd
      if (!cwd || !isAbsolute(cwd)) denied('无法确认交付时的会话目录')
      const args = input as { files: { path: string }[] }
      const files = args.files.map((file) =>
        !isAbsolute(file.path) && file.path.split(/[/\\]/).includes('..')
          ? { ...file, path: resolve(cwd, file.path) }
          : file,
      )
      return tool.execute({ ...args, files }, exec)
    },
  }
}

/** Each view lives in a separate Cordis scope. No global replacement. */
export function apply(
  ctx: Context,
  config: { surface: 'source' | 'tools' | 'preview' | 'media' | 'changes' | 'native' },
) {
  if (config.surface === 'native') {
    // Some hosts register all file tools together. Install once, preserving
    // the host's own dependencies and scoped fs in the read_image child.
    ctx.inject(nativeFileTools.inject, (scope) => {
      const inject: Context['inject'] = (needs, install) =>
        scope.inject(
          Array.isArray(needs)
            ? [...new Set([...needs, ...nativeFileTools.inject])]
            : { ...Object.fromEntries(nativeFileTools.inject.map((key) => [key, true])), ...needs },
          install,
        )
      nativeFileTools.apply(scope.extend({ inject }), nativeFileTools.Config({}))
    })
    ctx.inject(nativePresent.inject, (scope) => {
      const tools = {
        register: (tool: ToolDefinition) =>
          scope.tools.register(tool.name === 'present' ? legacyPresent(tool) : tool),
      }
      const host = nativePresent.inject.includes('workingDirectory')
        ? scope
        : scope.extend({ tools })
      nativePresent.apply(host, nativePresent.Config())
    })
    return
  }
  if (config.surface === 'changes') {
    new FileToolChanges(ctx)
    return
  }
  if (config.surface === 'source') {
    ctx.provide('huohuoFiles', new WorkspaceFiles(ctx.fs))
    return
  }
  const access = ctx.huohuoFiles
  switch (config.surface) {
    case 'preview':
      ctx.provide('fs', access.preview())
      break
    case 'media':
      ctx.provide(
        'fs',
        access.inlineMedia((path) => registeredRoot(ctx.workspaceRegistry, path)),
      )
      break
    case 'tools':
      ctx.on('tools/execute', (exec, next) => access.dispatch(ctx, exec, next))
      ctx.provide('fs', access.tools())
      break
    default:
      throw Error('未指定文件访问入口')
  }
}
