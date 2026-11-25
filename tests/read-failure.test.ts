import test from 'node:test'
import assert from 'node:assert/strict'
import { readFailure, readReport } from '../product/ui/shared/read-failure.js'
import { request, ApiError } from '../product/ui/shared/api.js'

test('读取错误分类提供可行动的指引，诊断报告不包含原始响应或凭据', () => {
  const failure = readFailure(
    new SyntaxError('The string did not match the expected pattern. ?token=private'),
  )
  assert.equal(failure.kind, 'response')
  assert.match(failure.steps, /刷新.*页面/)
  assert.doesNotMatch(readReport(failure, '委托记录'), /private|token=|expected pattern/)
  assert.equal(readFailure(new TypeError('Failed to fetch')).kind, 'network')
  assert.equal(readFailure(new ApiError('denied', 403)).kind, 'access')
  assert.equal(readFailure(new ApiError('unavailable', 503)).kind, 'service')
  assert.equal(readFailure(new ApiError('missing', 404)).kind, 'missing')
  assert.equal(readFailure(new Error('记录内容超过页面读取上限')).kind, 'oversized')
})

test('401/403 即使返回 HTML 仍保留拒绝访问状态，不能变成解析失败', async () => {
  const original = globalThis.fetch
  try {
    for (const status of [401, 403]) {
      globalThis.fetch = async () => new Response('<html>login</html>', { status })
      await assert.rejects(
        request('mandates'),
        (e: unknown) =>
          e instanceof ApiError && e.status === status && readFailure(e).kind === 'access',
      )
    }
  } finally {
    globalThis.fetch = original
  }
})

test('非 JSON、离线与服务错误分别归类；读取不重试，写入路径保持一次调用', async () => {
  const original = globalThis.fetch
  let calls = 0
  try {
    globalThis.fetch = async () => {
      calls++
      return new Response('<html>unexpected</html>')
    }
    await assert.rejects(request('mandates'), (e: unknown) => readFailure(e).kind === 'response')
    assert.equal(calls, 1)
    globalThis.fetch = async () => {
      throw new TypeError('Load failed')
    }
    await assert.rejects(request('investment'), (e: unknown) => readFailure(e).kind === 'network')
    globalThis.fetch = async () => new Response('<html>gateway</html>', { status: 502 })
    await assert.rejects(request('strategies'), (e: unknown) => readFailure(e).kind === 'service')
    calls = 0
    globalThis.fetch = async () => {
      calls++
      throw new TypeError('connection lost')
    }
    await assert.rejects(request('mandate-command', { action: 'pause' }), /connection lost/)
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = original
  }
})

test('响应超限保留独立类别；普通网关502仍归服务错误，不回显任意错误正文', async () => {
  const original = globalThis.fetch
  try {
    for (const detail of [
      { error: 'response_too_large', detail: 'private token=secret' },
      { detail: '响应过大，请缩小查询范围' },
    ]) {
      globalThis.fetch = async () => Response.json(detail, { status: 502 })
      await assert.rejects(request('mandate-summaries'), (e: unknown) => {
        assert.equal(readFailure(e).kind, 'oversized')
        assert.equal((e as ApiError).status, 502)
        assert.doesNotMatch((e as Error).message, /private|secret/)
        return true
      })
    }
    globalThis.fetch = async () => Response.json({ detail: 'other failure' }, { status: 502 })
    await assert.rejects(request('mandate-summaries'), (e: unknown) => readFailure(e).kind === 'service')
  } finally {
    globalThis.fetch = original
  }
})
