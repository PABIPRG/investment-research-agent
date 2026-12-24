import test from 'node:test'
import assert from 'node:assert/strict'
import {
  installUiLocale,
  text,
  uiDictionaries,
  type UiLocaleRuntime,
} from '../product/ui/i18n/runtime.js'
import { arrivalStatus } from '../product/ui/shell/arrival-model.js'
import { failureCopy } from '../product/ui/shell/failure-model.js'
import type { MandateView } from '../product/ui/mandates/model.js'

function host() {
  let snapshot = { active: 'zh', revision: 0 }
  const dicts = new Map<string, Record<string, string>>()
  const listeners = new Set<() => void>()
  const locale: UiLocaleRuntime = {
    register: (_ns, id, dict) => {
      dicts.set(id, dict)
      return () => {
        dicts.delete(id)
      }
    },
    bind:
      () =>
      (key, values = {}) =>
        (dicts.get(snapshot.active)?.[key] || key).replace(/\{(\w+)\}/g, (_, name: string) =>
          String(values[name] ?? `{${name}}`),
        ),
    getSnapshot: () => snapshot,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
  }
  return {
    locale,
    dicts,
    switch: (active: string) => {
      snapshot = { active, revision: snapshot.revision + 1 }
      listeners.forEach((fn) => fn())
    },
  }
}

test('通用词典双语键与参数保持一致，不显示未替换的占位符', () => {
  assert.deepEqual(Object.keys(uiDictionaries.zh).sort(), Object.keys(uiDictionaries.en).sort())
  for (const key of Object.keys(uiDictionaries.zh) as (keyof typeof uiDictionaries.zh)[])
    assert.deepEqual(
      uiDictionaries.zh[key].match(/\{\w+\}/g)?.sort(),
      uiDictionaries.en[key].match(/\{\w+\}/g)?.sort(),
      key,
    )
})

test('翻译跟随宿主语言，动态设置标签不固化初次语言，卸载清理注册', () => {
  const h = host(),
    dispose = installUiLocale(h.locale)
  const label = () => text('nav.chat')
  assert.equal(label(), '对话')
  h.switch('en')
  assert.equal(label(), 'Chat')
  assert.equal(text('account.counts', { holdings: 2, watchlist: 3 }), '2 holdings · 3 watched →')
  assert.match(failureCopy('MISSING_CREDENTIAL').detail, /Settings → Models/)
  assert.equal(failureCopy('NETWORK_UNKNOWN').configure, false)
  assert.doesNotMatch(failureCopy('NETWORK_UNKNOWN').detail, /API key/i)
  h.switch('zh')
  assert.equal(label(), '对话')
  dispose()
  assert.equal(h.dicts.size, 0)
})

test('首页状态切换语言时保留原始研究错误与用户内容', () => {
  const h = host(),
    dispose = installUiLocale(h.locale)
  h.switch('en')
  const error = '原始研究回执错误，600519'
  const item = {
    mandate: { status: 'tracking' },
    executions: [{ status: 'failed', result: { error } }],
  } as unknown as MandateView
  const state = arrivalStatus(item, text)
  assert.equal(state.title, 'This research did not complete')
  assert.ok(state.detail.includes(error))
  dispose()
})
