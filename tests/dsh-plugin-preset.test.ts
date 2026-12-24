import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('huohuo-dsh preset 补齐上下文压缩、工具结果裁剪与时钟，并禁用不可达的 spill-policy', async () => {
  const patch = await readFile(
    new URL('../../packages/dsh-plugin/cordis.patch.yml', import.meta.url),
    'utf8',
  )

  // Host spill paths would fall outside the conversation workspace.
  assert.match(patch, /- id:\s*spill-policy\s*\n\s*disabled:\s*true/)
  // Existing ui-permission guard remains disabled on the UI surface.
  assert.match(patch, /- id:\s*ui-permission\s*\n\s*disabled:\s*true/)

  const presetSection = patch.split('- id: preset-huohuo-dsh')[1]
  assert.ok(presetSection, 'missing preset-huohuo-dsh block')

  for (const requiredPlugin of [
    '@pab-iprg/huohuo-dsh/agent',
    '@deepseek-ai/dsh-tool-skill',
    '@deepseek-ai/dsh-tool-ask-user',
    '@pab-iprg/huohuo-dsh/files',
    '@deepseek-ai/dsh-time-context',
    '@deepseek-ai/dsh-compaction-basic',
    '@deepseek-ai/dsh-command-compact',
    '@deepseek-ai/dsh-compaction-tool-result-pruner',
  ]) {
    assert.ok(
      presetSection.includes(`name: '${requiredPlugin}'`),
      `preset-huohuo-dsh missing plugin ${requiredPlugin}`,
    )
  }

  assert.match(presetSection, /thresholdChars:\s*8192/)
  assert.match(presetSection, /headChars:\s*4096/)
  assert.match(presetSection, /tailChars:\s*1024/)
})

test('产品预设与浏览器回放都要保留原生预览，按入口隔离授权，变更记录不扫描上级仓库', async () => {
  for (const file of ['packages/dsh-plugin/cordis.patch.yml', 'product/bundle/chat.patch.yml']) {
    const patch = await readFile(new URL('../../' + file, import.meta.url), 'utf8')
    for (const [id, service, mode] of [
      ['workspace-files', 'fs', 'preview'],
      ['session-controller', 'fs', 'media'],
      ['workspace-changes', 'subprocess', 'changes'],
    ]) {
      const isolation = 'isolate: { ' + service + ': huohuo-' + mode + ' }'
      assert.ok(patch.includes('- id: ' + id + '\n  ' + isolation), id)
      assert.equal(patch.split(isolation).length, 3, '每个隔离范围只对应一个消费者和一个提供者')
      assert.ok(patch.includes('config: { surface: ' + mode + ' }'))
    }
    assert.ok(patch.includes('config: { surface: tools }'))
    assert.equal(patch.match(/config: \{ surface: native \}/g)?.length, 1)
    assert.ok(patch.includes('inject: [huohuoFiles, workspaceRegistry]'))
    assert.ok(patch.includes("name: '@deepseek-ai/dsh-fs-observation-policy'"))
    assert.doesNotMatch(
      patch,
      /name: '@deepseek-ai\/dsh-tool-fs'|surface: images|, workingDirectory/,
    )
    assert.doesNotMatch(patch, /name: '@deepseek-ai\/dsh-tool-present'/)
    assert.doesNotMatch(patch, /- id: ui-sidebar-(?:files|documentpreview)\s+disabled: true/)
  }
})
