import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('huohuo-dsh preset 补齐上下文压缩、工具结果裁剪与时钟，并禁用不可达的 spill-policy', async () => {
  const patch = await readFile(
    new URL('../../packages/dsh-plugin/cordis.patch.yml', import.meta.url),
    'utf8',
  )

  // Host-plane spill-policy is disabled because chat guard blocks read/grep.
  assert.match(patch, /- id:\s*spill-policy\s*\n\s*disabled:\s*true/)
  // Existing ui-permission guard remains disabled on the UI surface.
  assert.match(patch, /- id:\s*ui-permission\s*\n\s*disabled:\s*true/)

  const presetSection = patch.split('- id: preset-huohuo-dsh')[1]
  assert.ok(presetSection, 'missing preset-huohuo-dsh block')

  for (const requiredPlugin of [
    '@pab-iprg/huohuo-dsh/agent',
    '@deepseek-ai/dsh-tool-skill',
    '@deepseek-ai/dsh-tool-ask-user',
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
