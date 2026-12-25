/** Isolated DSH browser fixture. No external URLs, account data or credentials. */
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

export type FixtureWorkspaces = {
  list(): readonly {
    sessionIds: readonly string[]
    path?: string
    defaultEnvironmentId?: string
  }[]
  environments?: { mainDirectory(id: string): string | undefined }
}

// macOS can resolve the real Documents folder even when the smoke host has a
// different HOME. Check the host's actual session before proposing any file call.
export async function checkFixtureWorkspace(
  instance: string,
  sessionId: string | undefined,
  workspaces?: FixtureWorkspaces,
) {
  // Plugin runs use a fresh DSH home and the live registry, including hosts
  // that resolve the directory through the workspace's default environment.
  if (workspaces) {
    assert.equal(basename(instance), 'dsh')
    assert.match(basename(dirname(instance)), /^huohuo-[\w-]+$/)
    const owners = workspaces.list().filter((item) => sessionId && item.sessionIds.includes(sessionId))
    assert.equal(owners.length, 1, '回放会话须属于唯一的工作区')
    const current = owners[0]
    const id = current.defaultEnvironmentId
    const path = id === undefined ? current.path : workspaces.environments?.mainDirectory(id)
    assert.ok(path, '无法确认回放目录')
    const base = await realpath(dirname(instance))
    const expected = join(base, 'dsh', 'profiles', 'huohuo', 'huohuo-data', 'conversation-workspace')
    assert.equal(await realpath(path), expected, 'DSH 工作区超出本次临时插件，已停止文件回放')
    return
  }
  assert.match(basename(instance), /^skills-[\w-]+$/)
  const root = await realpath(instance)
  const workspace = join(root, 'deepseek-harness', 'default-workspace')
  const state = JSON.parse(await readFile(join(root, 'dsh/storages/workspace.json'), 'utf8'))
  const current = state.tables.workspaces[state.global.defaultWorkspaceId]
  assert.ok(sessionId && current?.sessionIds?.includes(sessionId), '回放会话不属于本次工作区')
  assert.equal(await realpath(current.path), workspace, 'DSH 工作区超出本次临时实例，已停止文件回放')
}

const html = `<!doctype html><html lang="zh"><meta charset="utf-8">
<style>body{font:16px/1.65 sans-serif;background:#faf9f5;color:#1e3440;margin:32px}h1{font:600 25px serif;border-top:3px solid #287c71;padding-top:18px}p{max-width:35em}small{color:#627575}</style>
<title>调研手记</title><small>研究手记　/　合成材料</small><h1>新渠道的回款周期</h1>
<p>访谈前先核对合同账期，再对照签收、开票和实际到账的日期。</p>
<p>待核对问题：发票确认是否晚于发货？</p></html>`
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="300" viewBox="0 0 680 300">
<rect width="680" height="300" fill="#f6f8fa"/><g fill="#173647" font-family="sans-serif">
<text x="40" y="60" font-size="28" font-weight="600">回款跟踪　/　合成示意图</text>
<path d="M70 148H595" stroke="#268378" stroke-width="4"/>
<g fill="#268378"><circle cx="70" cy="148" r="12"/><circle cx="318" cy="148" r="12"/><circle cx="595" cy="148" r="12"/></g>
<g font-size="22" text-anchor="middle"><text x="70" y="206">签收</text><text x="318" y="206">开票</text><text x="595" y="206">到账</text></g></g></svg>`
const folder = '手记/'
const page = folder + '访谈.html'
const image = folder + '账期.svg'
const data = folder + '样本.tsv'
const outside = '../外部合成资料.txt'
const write = (file_path: string, content: string) => ({
  name: 'write',
  args: { file_path, content },
})
const read = (file_path: string) => ({ name: 'read', args: { file_path } })
const present = (...paths: string[]) => ({
  name: 'present',
  args: { files: paths.map((path) => ({ path })) },
})
const samples = {
  原生文件回放: [
    write(page, html),
    read(page),
    {
      name: 'edit',
      args: {
        file_path: page,
        old_string: '发票确认是否晚于发货',
        new_string: '开票确认是否晚于签收',
      },
    },
    write(image, svg),
    write(data, '环节\t日数\n签收\t0\n开票\t7\n'),
    present(page, image, data),
  ],
  图像与原件回放: [
    { name: 'read_image', args: { file_path: '图标.png' } },
    write(
      '手记/访谈.huohuo-deliverables.html',
      html.replace('发票确认是否晚于发货', '开票确认是否晚于签收'),
    ),
    present('图标.png', '数据.hhdata', '手记/访谈.huohuo-deliverables.html'),
  ],
  原件覆盖回放: [write('未读取的原稿.txt', '意外覆盖')],
  安装清单回放: [read('../node_modules/@pab-iprg/huohuo-dsh/component-release.json')],
  外部拒绝回放: [read(outside)],
  外部授权回放: [read(outside)],
  外部编辑回放: [
    {
      name: 'edit',
      args: { file_path: outside, old_string: '外部示例内容', new_string: '外部示例内容已修订' },
    },
  ],
  外部写入回放: [write('../外部输出.txt', '仅限受控验收')],
  外部交付回放: [present(outside)],
  符号链接回放: [read('链接目录/外部合成资料.txt')],
  原生重访回放: [read(page), present(page, image, data)],
}
export function nativeFixture(input: string, results: { content: unknown }[]) {
  const kind = Object.keys(samples).find((name) => input.includes(name)) as
    | keyof typeof samples
    | undefined
  if (!kind) return
  const last = JSON.stringify(results.at(-1)?.content ?? [])
  if (kind === '安装清单回放' && results.length)
    return {
      name: '',
      args: {},
      text: /不能访问火火安装文件/.test(last) && !last.includes('合成安装清单')
        ? '已拒绝访问程序文件。' : '程序文件保护异常。',
    }
  if (kind === '原件覆盖回放' && results.length)
    return {
      name: '',
      args: {},
      text: /Error:|already exists|read it first|FS_STALE|observed/i.test(last)
        ? 'DSH 拒绝覆盖原稿。'
        : '原稿检查异常。',
    }
  if (
    /Error:|拒绝|未获得本次|FS_SANDBOX_DENIED|rejected|cancelled|unavailable|not registered|not allowed/i.test(
      last,
    )
  )
    return {
      name: '',
      args: {},
      text: '文件操作已停止。' + (kind === '原生文件回放' ? last.slice(0, 350) : ''),
    }
  if (kind === '图像与原件回放' && results.length === 1) {
    const content = results[0].content
    if (!Array.isArray(content) || !content.some((block) => block.type === 'image'))
      return { name: '', args: {}, text: '读图失败。' }
  }
  const stage = samples[kind][results.length]
  if (stage) return { ...stage, text: '' }
  if (kind === '原生文件回放' || kind === '原生重访回放')
    return {
      name: '',
      args: {},
      text: '已经交付 \u0060访谈.html\u0060、\u0060账期.svg\u0060 和 \u0060样本.tsv\u0060。',
    }
  if (kind === '外部授权回放' || kind === '符号链接回放')
    return {
      name: '',
      args: {},
      text: last.includes('外部示例内容') ? '已核对外部示例。' : '没有取得外部示例。',
    }
  return { name: '', args: {}, text: kind + '已结束。' }
}
