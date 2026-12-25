import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
async function verifyArchive(path, checksum, files, expected) {
  if (
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex') !== checksum
  ) {
    throw Error('归档摘要不一致')
  }
  for (const name of expected) if (!files.includes(name)) throw Error('缺失文件 ' + name)
}

export async function checkSources(root, temp, step, run) {
  if (existsSync(join(root, '.git'))) {
    await step('检查工作区冲突和空白错误', async () => {
      if ((await run('git', ['ls-files', '--unmerged'])).trim())
        throw Error('工作区仍有尚未解决的冲突')
      await run('git', ['diff', '--check', 'HEAD'])
    })
  }
  await step('核对 DSH 插件包', async (item) => {
    const out = join(temp, 'plugin')
    await run(process.execPath, ['scripts/pack-dsh-plugin.mjs', out])
    const { tarball, sha256, files, published } = await read(join(out, 'package-report.json'))
    if (
      published !== false ||
      files.some((f) => f.includes('playwright') || f.startsWith('tests/'))
    ) {
      throw Error('本地插件包包含测试依赖或发布状态异常')
    }
    await verifyArchive(tarball, sha256, files, [
      'client.js',
      'sidecar/huohuo/data_plane/providers/strategy.py',
      'sidecar/huohuo/strategies/composable.py',
      'skills/strategies/SKILL.md',
      'skills/strategies/composable-rule.md',
    ])
    item.summary = files.length + ' 个文件'
    item.sha256 = sha256
  })
  await step('核对源码包与验收入口', async (item) => {
    const out = join(temp, 'source')
    await run(process.execPath, ['scripts/export-handoff.mjs', '--fresh-out', out])
    const { archive, sha256, files } = await read(join(out, 'handoff-report.json'))
    const folder = join(out, 'investment-research-agent')
    const manifest = await read(join(folder, 'SOURCE-MANIFEST.json'))
    await verifyArchive(
      archive,
      sha256,
      manifest.files.map((f) => f.path),
      [
        'scripts/verify-strategies.mjs',
        'scripts/uat-composable.mjs',
        'scripts/uat-strategy-chat.mjs',
        'tests/strategy-chat-model.ts',
        'product/skills/chat/strategies/SKILL.md',
        'product/huohuo-strategy-author/references/guide.md',
        'tests/strategy_layout_fixture.py',
        'docs/策略数据源与覆盖.md',
        'docs/开发指引.md',
        'README.md',
        'README.en.md',
      ],
    )
    const pkg = await read(join(folder, 'package.json'))
    if (!pkg.scripts['verify:strategies'] || !pkg.devDependencies['playwright-core'])
      throw Error('源码缺少验收命令或浏览器驱动')
    item.summary = files + ' 个文件'
    item.sha256 = sha256
  })
}
