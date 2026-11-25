import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeFileInput, openNativeFiles } from '../product/ui/dsh/rc2-composer.js'
import { installMandateSource } from '../product/ui/dsh/mandate-source.js'
import { listenPicker } from '../product/ui/references/picker-events.js'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'

test('附件兼容入口只操作同一composer内唯一可用的原生文件输入', () => {
  let clicks = 0
  const file = { disabled: false, click: () => clicks++ }
  const anchor = (files: unknown[]) =>
    ({ closest: () => ({ querySelectorAll: () => files }) }) as unknown as HTMLElement
  assert.equal(nativeFileInput(anchor([])), undefined)
  assert.equal(openNativeFiles(anchor([file, file])), false)
  assert.equal(clicks, 0)
  assert.equal(openNativeFiles(anchor([file])), true)
  file.disabled = true
  assert.equal(openNativeFiles(anchor([file])), false)
  assert.equal(clicks, 1)
})

test('@重试通过产品选择端口保留查询和选区，不读取原生控制器或调度微任务', async () => {
  const originalFetch = globalThis.fetch,
    originalWindow = globalThis.window
  let source: InputTriggerSource | undefined
  const disposers: Array<() => void> = []
  let selected: unknown
  try {
    globalThis.window = new EventTarget() as unknown as Window & typeof globalThis
    globalThis.fetch = async () => new Response('{}', { status: 503 })
    installMandateSource({
      effect: (install: () => void | (() => void)) => {
        const off = install()
        if (off) disposers.push(off)
      },
      inputTriggers: {
        registerSource: (value: InputTriggerSource) => {
          source = value
          return () => {}
        },
      },
    } as any)
    assert.ok(source)
    const session = { sessionId: 'test-session' } as any
    const options = await source.candidates(session, {
      query: '600879',
      position: 'inline',
      drilled: false,
      signal: new AbortController().signal,
    })
    const off = listenPicker(session.sessionId, (request) => (selected = request))
    disposers.push(off)
    const span = { start: 4, end: 11, draftRev: 3 }
    assert.equal(
      source.onPick({
        candidate: options[0],
        session,
        position: 'inline',
        via: 'menu',
        action: 'pick',
        span,
      }),
      'handled',
    )
    assert.deepEqual(selected, { selection: span, query: '600879' })
  } finally {
    for (const dispose of disposers.reverse()) dispose()
    globalThis.fetch = originalFetch
    globalThis.window = originalWindow
  }
})
