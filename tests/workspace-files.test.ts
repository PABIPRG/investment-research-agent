import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type {
  ToolDefinition,
  ToolDispatchExecution,
  ToolExecutionResult,
  ToolRunContext,
} from '@deepseek-ai/dsh-tools'
import { WorkspaceFiles, apply, legacyPresent } from '../product/chat/workspace-files.js'
import { downloadWorkspaceFile } from '../product/ui/deliverables/workspace-download.js'
import { createDeliverableDownload } from '../product/ui/deliverables/bridge.js'
import { checkFixtureWorkspace } from './native-file-fixture.js'

const forbidden = { code: 'FS_SANDBOX_DENIED' }
const ok = async () => ({ isError: false, content: [] }) as unknown as ToolExecutionResult

test('文件回放必须核对 DSH 当前会话所在的实际目录，拒绝默认目录偏移和会话错配', async t => {
  const { rm } = await import('node:fs/promises')
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'skills-'))
  t.after(() => rm(dir, { recursive:true, force:true }))
  const root = join(dir, 'deepseek-harness', 'default-workspace')
  const storage = join(dir, 'dsh/storages')
  await mkdir(root, {recursive:true})
  await mkdir(storage, {recursive:true})
  const save = (path: string) => writeFile(join(storage,'workspace.json'), JSON.stringify({
    global: { defaultWorkspaceId:'only' },
    tables: { workspaces:{ only:{ path, sessionIds:['current'] } } },
  }))
  await save(dir)
  await assert.rejects(checkFixtureWorkspace(dir, 'current'), /超出本次/)
  await save(root)
  await assert.rejects(checkFixtureWorkspace(dir, 'stale'), /会话/)
  await checkFixtureWorkspace(dir, 'current')
})

test('插件回放只写入临时 Profile 的当前会话目录，兼容 DSH 环境目录', async (t) => {
  const { rm } = await import('node:fs/promises')
  const base = await mkdtemp(join(await realpath(tmpdir()), 'huohuo-dsh-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const home = join(base, 'dsh')
  const path = join(home, 'profiles', 'huohuo', 'huohuo-data', 'conversation-workspace')
  await mkdir(path, { recursive: true })
  const workspace = { path, sessionIds: ['current'] }
  const direct = { list: () => [workspace] }
  await checkFixtureWorkspace(home, 'current', direct)
  await assert.rejects(checkFixtureWorkspace(home, 'stale', direct), /会话/)
  await assert.rejects(checkFixtureWorkspace(home, 'current', { list: () => [workspace, workspace] }), /会话/)
  const shifted = { list: () => [{ ...workspace, defaultEnvironmentId: 'active' }] }
  await assert.rejects(checkFixtureWorkspace(home, 'current', shifted), /目录/)
  const active = (location: string) => ({
    ...shifted,
    environments: { mainDirectory: (id: string) => id === 'active' ? location : undefined },
  })
  await assert.rejects(checkFixtureWorkspace(home, 'current', active(base)), /超出本次/)
  await checkFixtureWorkspace(home, 'current', active(path))
})

async function setup(t: TestContext) {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'huohuo-scope-'))
  const root = join(temp, 'workspace'),
    other = join(temp, 'other'),
    outside = join(temp, '外部资料.txt')
  await Promise.all([mkdir(root), mkdir(other), writeFile(outside, '初版')])
  const host = new Context()
  const plugin = host.plugin(LocalFileSystem, { cwd: root })
  await plugin
  t.after(async () => {
    await plugin.dispose()
  })
  const access = new WorkspaceFiles(host.fs)
  const prompts: string[] = []
  const approval = {
    request: async ({ reason }: { reason: string }) => {
      prompts.push(reason)
      return 'allowed-once'
    },
  }
  const policy = { mode: 'workspace-write', workspaceRoot: root }
  const session = { header: { cwd: root as string | undefined } }
  const ctx = {
    workingDirectory: { ensure: () => root },
    get(name: string) {
      assert.equal(name, 'workingDirectory')
      return ctx.workingDirectory
    },
    sandboxPolicy: { resolve: () => policy },
    approval,
  } as unknown as Context
  const signal = new AbortController().signal
  function run(name: string, path: string | string[], next = ok, extra = {}) {
    const args =
      name === 'present'
        ? { files: [path].flat().map((path) => ({ path })) }
        : { file_path: path, ...extra }
    const exec = {
      agent: { session },
      name,
      arguments: args,
      signal,
      callId: 'test',
    } as unknown as ToolDispatchExecution
    return access.dispatch(ctx, exec, next)
  }
  return { root, outside, other, signal, run, access, prompts, approval, policy, ctx, session }
}

test('程序安装文件和源码不进入审批，其他位置同名文件仍逐次审批', async (t) => {
  const { root, other, run, prompts } = await setup(t)
  const plugin = join(other, 'node_modules', '@pab-iprg', 'huohuo-dsh')
  await mkdir(plugin, { recursive: true })
  const manifest = join(plugin, 'component-release.json')
  const alias = join(root, '清单.json')
  await writeFile(manifest, '{}')
  if (process.platform !== 'win32') {
    await symlink(manifest, alias)
    await assert.rejects(run('read', alias), forbidden)
  }
  const userFile = join(other, 'component-release.json')
  await writeFile(userFile, '用户自有资料')
  for (const file of [
    manifest,
    join(plugin, 'README.md'),
    join(plugin, 'python-catalog.json'),
    join(process.cwd(), 'sidecar/huohuo/strategies/composable.py'),
  ]) {
    await assert.rejects(
      run('read', file, () => assert.fail('不应执行读取')),
      forbidden,
    )
  }
  await assert.rejects(run('present', [userFile, manifest]), forbidden)
  await assert.rejects(run('read', other), forbidden)
  assert.deepEqual(prompts, [])
  await run('read', userFile)
  await run('read', userFile)
  assert.equal(prompts.length, 2)
})

test('只有会话头提供的目录与沙箱根目录一致时，旧宿主才能使用文件工具', async (t) => {
  const { root, other, outside, access, ctx, session, run, prompts } = await setup(t)
  Reflect.deleteProperty(ctx, 'workingDirectory')
  const file = join(root, '旧版会话.txt')
  await writeFile(file, '仅供合成验证')
  await run('read', '旧版会话.txt', async () => {
    const tools = access.tools()
    const target = await tools.resolve('旧版会话.txt', { cwd: root })
    assert.equal(await tools.readText(target), '仅供合成验证')
    return ok()
  })
  await run('read', outside)
  assert.equal(prompts.length, 1)
  for (const cwd of [undefined, '.', other]) {
    session.header.cwd = cwd
    await assert.rejects(
      run('read', file, () => assert.fail('不应调用文件工具')),
      forbidden,
    )
  }
})

test('普通文件不限扩展名，使用 DSH 真实路径。工具上下文、原生正文与目录授权分别检查', async (t) => {
  const { root, run, access, prompts, signal } = await setup(t)
  const path = join(root, '草稿.huohuo-deliverables.other')
  await writeFile(path, '自定义')
  const tools = access.tools(),
    view = access.preview()
  await assert.rejects(tools.resolve(path), forbidden)
  for (const name of ['read', 'read_image', 'write', 'edit', 'present']) {
    await run(name, path, async () => {
      const target = await tools.resolve(path, { cwd: root })
      assert.equal(await tools.readText(target), '自定义')
      await assert.rejects(tools.resolve('other'), forbidden)
      return ok()
    })
  }
  assert.deepEqual(prompts, [])
  const target = await view.resolve(path, { cwd: root })
  assert.equal(await view.readText(target), '自定义')
  const media = access.inlineMedia()
  await assert.rejects(media.resolve(path), forbidden)
  await writeFile(path, '不同版本')
  await assert.rejects(media.resolve(path), forbidden)
  const noSession = await view.resolve(path, { signal })
  await assert.rejects(view.readBytes(noSession, signal, 128), forbidden)
})

test('DSH 创建会话能解析登记的工作区根目录，无会话媒体入口仍不能读取文件或列出目录', async (t) => {
  const { root, other, outside, access, signal } = await setup(t)
  const cwd = await realpath(root)
  const registered = new Set([cwd])
  // Newer DSH hosts add operations the pinned SDK doesn't have.
  Object.defineProperty(access.fs, 'writeBytes', {
    configurable: true,
    value: () => assert.fail('不能透传写入'),
  })
  const media = access.inlineMedia((path) => registered.has(path))
  assert.equal(Reflect.get(media, 'writeBytes'), undefined)
  const file = join(cwd, '资料.txt')
  await writeFile(file, '工作区资料')
  const target = await media.resolve(cwd)
  assert.equal(media.processPath(target), cwd)
  await assert.rejects(media.resolve(cwd, { cwd }), forbidden)
  await assert.rejects(media.stat(target, signal), forbidden)
  await assert.rejects(media.listDir(target, signal), forbidden)
  for (const path of [file, other, outside, join(cwd, 'missing')]) {
    await assert.rejects(media.resolve(path), forbidden)
    await assert.rejects(media.resolve(path, { signal }), forbidden)
  }
  const ordinary = await access.fs.resolve(file)
  await assert.rejects(media.readBytes(ordinary, signal, 128), forbidden)
  await assert.rejects(media.readText(ordinary, signal), forbidden)
  registered.add(file)
  await assert.rejects(media.resolve(file), forbidden)
  registered.delete(cwd)
  await assert.rejects(media.resolve(cwd), forbidden)
  registered.add(cwd)
  await rename(cwd, cwd + '-original')
  await symlink(other, cwd, 'junction')
  await assert.rejects(media.resolve(cwd), forbidden)
})

test('创建会话跟随 DSH 登记的工作区或默认环境，不能沿用已切换的旧目录', async (t) => {
  const { root, other, access, signal } = await setup(t)
  const cwd = await realpath(root)
  const next = await realpath(other)
  const workspace = { path: cwd, defaultEnvironmentId: undefined as string | undefined }
  const registry = {
    list: () => [workspace],
    environments: { mainDirectory: (id: string) => (id === 'second' ? next : undefined) },
  }
  const ctx = new Context()
  ctx.provide('huohuoFiles', access)
  ctx.provide('workspaceRegistry', registry as unknown as Context['workspaceRegistry'])
  apply(ctx, { surface: 'media' })
  assert.equal(ctx.fs.processPath(await ctx.fs.resolve(cwd)), cwd)
  workspace.defaultEnvironmentId = 'second'
  await assert.rejects(ctx.fs.resolve(cwd), forbidden)
  const target = await ctx.fs.resolve(next)
  assert.equal(ctx.fs.processPath(target), next)
  await assert.rejects(ctx.fs.stat(target, signal), forbidden)
  workspace.defaultEnvironmentId = 'missing'
  await assert.rejects(ctx.fs.resolve(cwd), forbidden)
  await assert.rejects(ctx.fs.resolve(next), forbidden)
})

test('拒绝、取消、无授权通道时，所有工作区外工具均不读取、写入或交付，包含临时目录和混合交付', async (t) => {
  const { root, outside, run, access, approval, policy } = await setup(t)
  let executions = 0
  for (const mode of ['workspace-write', 'danger-full-access']) {
    policy.mode = mode
    for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
      for (const name of ['read', 'read_image', 'write', 'edit', 'present']) {
        let reason = ''
        approval.request = async (request) => {
          reason = request.reason
          return outcome
        }
        await assert.rejects(
          run(name, name === 'present' ? ['inside', outside] : outside, async () => {
            executions++
            return ok()
          }),
        )
        assert.ok(reason.includes(JSON.stringify(outside)))
      }
    }
  }
  assert.equal(executions, 0)
  assert.equal(await readFile(outside, 'utf8'), '初版')
  await assert.rejects(access.forPreview(root, outside), forbidden)
})

test('不能用手填提权理由取代实际路径审批，拒绝控制字符、缺少会话和无效交付', async (t) => {
  const { outside, run, access, prompts } = await setup(t)
  await assert.rejects(
    run('write', outside, ok, {
      sandbox_permissions: 'danger-full-access',
      justification: '不同请求 ' + outside,
    }),
    forbidden,
  )
  await assert.rejects(run('read', '\u202e资料.txt'), forbidden)
  await assert.rejects(run('present', []), forbidden)
  await assert.rejects(
    access.dispatch({} as Context, { name: 'edit' } as ToolDispatchExecution, ok),
    forbidden,
  )
  assert.deepEqual(prompts, [])
})

test('一次读取不能授权第二次读取、无会话文件接口或预览。交付仅授权本工作区本次运行中的这一版本', async (t) => {
  const { root, other, outside, run, access, prompts } = await setup(t)
  await run('read', outside)
  await run('read', outside)
  assert.equal(prompts.length, 2)
  const view = access.preview()
  await assert.rejects(view.resolve(outside, { cwd: root }), forbidden)
  await assert.rejects(view.lstat(outside, { cwd: root }), forbidden)
  await run('present', outside)
  assert.equal(prompts.length, 3)
  const target = await view.resolve(outside, { cwd: root })
  assert.equal(await view.readText(target), '初版')
  await assert.rejects(access.forPreview(other, outside), forbidden)
  await assert.rejects(access.inlineMedia().resolve(outside), forbidden)
  await assert.rejects(new WorkspaceFiles(access.fs).forPreview(root, outside), forbidden)
  await writeFile(outside, '授权后改变的版本')
  await assert.rejects(view.stat(target), forbidden)
  await assert.rejects(view.readText(target), forbidden)
  await assert.rejects(access.forPreview(root, outside), forbidden)
})

test('同路径文件在等待审批时被替换，不能使用此前审批继续执行', async (t) => {
  const { root, outside, run, access, approval } = await setup(t)
  let executed = false
  approval.request = async () => {
    await rename(outside, outside + '.bak')
    await writeFile(outside, '替换内容')
    return 'allowed-once'
  }
  await assert.rejects(
    run('present', outside, async () => {
      executed = true
      return ok()
    }),
    forbidden,
  )
  assert.equal(executed, false)
  await assert.rejects(access.forPreview(root, outside), forbidden)
})

test(
  '工作区内链接不允许绕过外部审批和研究成果保护，目录不暴露目标元数据',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { root, outside, run, access, prompts } = await setup(t)
    const research = join(root, '.huohuo-deliverables'),
      alias = join(root, '别名'),
      externalLink = join(root, '链接')
    await mkdir(research)
    await writeFile(join(research, '内容.txt'), '受保护')
    await symlink(research, alias, 'dir')
    await symlink(outside, externalLink)
    await writeFile(join(root, '正常'), '普通')
    await run('read', externalLink)
    assert.ok(prompts[0].includes(outside))
    for (const path of [join(alias, '内容.txt'), join(research, '内容.txt')]) {
      await assert.rejects(run('read', path), forbidden)
      await assert.rejects(access.forPreview(root, path), forbidden)
    }
    const view = access.preview()
    const rows = await view.listDir(await view.resolve('.', { cwd: root }))
    assert.deepEqual(
      rows.map((item) => item.name),
      ['正常'],
    )
  },
)

test('原生文件按字节交付空文件和大于一个分片的二进制，改变时中止，原始路径不可越界', async (t) => {
  const { root, outside, access, signal } = await setup(t)
  const path = join(root, '特殊 (图).bin')
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(1600000, 255)]) {
    await writeFile(path, bytes)
    const response = await downloadWorkspaceFile(access, root, path, signal)
    assert.equal(response.headers.get('Content-Length'), String(bytes.length))
    assert.equal(response.headers.get('Content-Type'), 'application/octet-stream')
    assert.match(response.headers.get('Content-Disposition')!, /%28.*%29\.bin$/)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  }
  const response = await downloadWorkspaceFile(access, root, path, signal)
  const reader = response.body!.getReader()
  assert.equal((await reader.read()).value?.length, 512 * 1024)
  await writeFile(path, '正文变化')
  await assert.rejects(async () => {
    while (!(await reader.read()).done) {
      /* wait for EOF */
    }
  })
  await assert.rejects(downloadWorkspaceFile(access, root, outside, signal), forbidden)
})

test('旧版原生交付在沙箱检查后收到完整路径，调用参数和会话身份保持原样', async (t) => {
  const { root, outside } = await setup(t)
  const local = Object.freeze({ path: '手记/账期.svg' })
  const args = Object.freeze({
    files: [Object.freeze({ path: '../外部资料.txt', description: '附件' }), local],
  })
  const exec = {
    agent: { session: { header: { cwd: root } } },
    arguments: args,
  } as unknown as ToolRunContext
  const tool = legacyPresent({
    name: 'present',
    async execute(input, context) {
      assert.equal(context, exec)
      return input
    },
  } as ToolDefinition)
  assert.deepEqual(await tool.execute(args, exec), {
    files: [{ path: outside, description: '附件' }, local],
  })
  assert.equal(args.files[0].path, '../外部资料.txt')
  await assert.rejects(tool.execute(args, {} as ToolRunContext), forbidden)
})

test('旧宿主交付的相对路径只按原会话目录解析，仍核对外部授权、版本与链接目标', async (t) => {
  const { root, outside, access, signal, run } = await setup(t)
  const cwd = await realpath(root)
  const download = (path: string) => downloadWorkspaceFile(access, cwd, path, signal)
  await mkdir(join(cwd, '子目录'))
  await writeFile(join(cwd, '子目录', '资料.txt'), '交付内容')
  await assert.rejects(downloadWorkspaceFile(access, '.', '资料.txt', signal), /会话目录/)
  assert.equal(await (await download('子目录/资料.txt')).text(), '交付内容')
  const external = '../外部资料.txt'
  await assert.rejects(download(external), forbidden)
  await run('present', external)
  assert.equal(await (await download(external)).text(), '初版')
  await writeFile(outside, '内容已变化')
  await assert.rejects(download(external), forbidden)
  await symlink(join(cwd, '子目录'), join(cwd, '别名'), 'junction')
  await assert.rejects(download('别名/资料.txt'), /位置已改变/)
})

test('下载桥仅接受合法会话坐标，原生交付可超过两项，过期授权有专门提示', async () => {
  const request = (index: string) =>
    new Request(
      'http://localhost/api/huohuo/deliverables/download?sessionId=c&seq=4&index=' + index,
    )
  const received: number[] = []
  const bridge = createDeliverableDownload(
    'http://127.0.0.1:12345',
    'stub',
    async (_, seq, index) => {
      received.push(index)
      assert.equal(seq, 4)
      if (index === 5) throw Object.assign(new Error(), forbidden)
      return index === 2 ? new Response('第三份') : undefined
    },
  )
  for (const index of ['-1', '', '2&path=x', '2&index=0', '1.5', '9007199254740992']) {
    assert.equal((await bridge(request(index))).status, 400)
  }
  assert.equal(await (await bridge(request('2'))).text(), '第三份')
  assert.equal((await bridge(request('5'))).status, 403)
  assert.equal((await bridge(request('99'))).status, 404)
  assert.deepEqual(received, [2, 5, 99])
})

test('安装宿主原生文件工具各一次，附件服务就绪后才注册读图', async () => {
  const ctx = new Context()
  const names: string[] = []
  ctx.provide('tools', {
    register: (tool: ToolDefinition) => names.push(tool.name),
  } as unknown as Context['tools'])
  ctx.provide('fs', {} as Context['fs'])
  ctx.provide('sessionProjections', {} as Context['sessionProjections'])
  ctx.provide('workingDirectory', {} as Context['workingDirectory'])
  ctx.provide('systemPrompt', {
    getSectionOrder: () => 1,
    section: () => {},
  } as unknown as Context['systemPrompt'])
  apply(ctx, { surface: 'native' })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(names.sort(), ['edit', 'present', 'read', 'write'])
  ctx.provide('attachments', {} as Context['attachments'])
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(names.sort(), ['edit', 'present', 'read', 'read_image', 'write'])
})

test('变更记录按文件操作生成，不另行读取上级 Git 仓库', async (t) => {
  const { access } = await setup(t)
  const ctx = new Context()
  const release = ctx.provide('huohuoFiles', access)
  t.after(() => {
    release()
  })
  apply(ctx, { surface: 'changes' })
  assert.ok(ctx.subprocess)
  await assert.rejects(ctx.subprocess.resolveExecutable('git'), /工作区/)
})
