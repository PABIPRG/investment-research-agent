import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mountDshComposer,
  nativeFileInput,
  openNativeFiles,
} from '../product/ui/dsh/native-composer.js'
import { text } from '../product/ui/i18n/runtime.js'
import { installMandateSource } from '../product/ui/dsh/mandate-source.js'
import { listenPicker } from '../product/ui/references/picker-events.js'
import type { InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'

test('占位提示只改原文字节点，保留 DSH 的 React 插槽、复合提示和其他插件内容', (t) => {
  const hint = 'native placeholder'
  const fallback = { data: hint },
    other = { data: 'custom placeholder' },
    part = { data: hint }
  const placeholder = (...nodes: { data: string }[]) => ({
    get textContent() {
      return nodes.map((node) => node.data).join('')
    },
    set textContent(_value) {
      assert.fail('replacing a slot detaches the native React subtree')
    },
    ownerDocument: {
      createTreeWalker() {
        const iterator = nodes.values()
        return { nextNode: () => iterator.next().value ?? null }
      },
    },
  })
  const root = {
    querySelectorAll: (selector: string) =>
      selector === '[data-composer-placeholder]'
        ? [placeholder(fallback), placeholder(other), placeholder(part, { data: 'suffix' })]
        : [],
  }
  for (const [key, value] of Object.entries({
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    NodeFilter: { SHOW_TEXT: 4 },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const restore = mountDshComposer(root as unknown as HTMLElement, () => hint)
  assert.equal(fallback.data, text('chat.placeholder'))
  assert.equal(other.data, 'custom placeholder')
  assert.equal(part.data, hint)
  restore()
  assert.equal(fallback.data, hint)
})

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
