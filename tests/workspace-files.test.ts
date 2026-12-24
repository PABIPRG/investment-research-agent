import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { WorkspaceFiles, apply } from '../product/chat/workspace-files.js'
import { downloadWorkspaceFile } from '../product/ui/deliverables/workspace-download.js'
import { createDeliverableDownload } from '../product/ui/deliverables/bridge.js'

const forbidden = { code: 'FS_SANDBOX_DENIED' }
const ok = async () => ({ isError: false, content: [] }) as unknown as ToolExecutionResult

async function setup(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), 'huohuo-scope-'))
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
  const ctx = {
    workingDirectory: { ensure: () => root },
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
      agent: { session: {} },
      name,
      arguments: args,
      signal,
      callId: 'test',
    } as unknown as ToolDispatchExecution
    return access.dispatch(ctx, exec, next)
  }
  return { root, outside, other, signal, run, access, prompts, approval, policy }
}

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
