import test from 'node:test'
import assert from 'node:assert/strict'

import { researchHttpError } from '../product/tools/index.js'

test('research HTTP errors preserve sanitized code and detail', () => {
  const error = researchHttpError(400, {
    error: 'invalid_request',
    detail: '证据超过上限\n请缩小范围',
  })
  assert.equal(
    error.message,
    'HUOHUO_RESEARCH_HTTP_400:invalid_request: 证据超过上限 请缩小范围',
  )
})

test('research HTTP errors remain bounded without a JSON body', () => {
  assert.equal(researchHttpError(503, undefined).message, 'HUOHUO_RESEARCH_HTTP_503')
})
