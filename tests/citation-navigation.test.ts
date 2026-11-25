import test from 'node:test'
import assert from 'node:assert/strict'
import { evidenceKey } from '../product/ui/dsh/citation-navigation.js'
import { evidenceHref } from '../product/source-evidence.js'

const origin = 'http://127.0.0.1:18947'
const id = 'a'.repeat(64)
test('脚注按证据归属及条目定位，重复引用共用编号，不按模型链接文案匹配', () => {
  const path = evidenceHref({ session: 'one' }, id, '/records/1')
  assert.equal(evidenceKey(path, origin), evidenceKey(origin + path, origin))
  assert.notEqual(evidenceKey(path, origin), evidenceKey(evidenceHref({ session: 'two' }, id, '/records/1'), origin))
  assert.notEqual(evidenceKey(path, origin), evidenceKey(evidenceHref({ session: 'one' }, id, '/records/2'), origin))
  assert.equal(evidenceKey(path, origin, true), evidenceKey(evidenceHref({ session: 'one' }, id), origin, true))
  assert.equal(evidenceKey('https://example.org' + path, origin), undefined)
  assert.equal(evidenceKey('javascript:alert(1)', origin), undefined)
  assert.equal(evidenceKey('/api/huohuo/source-evidence?id=' + id, origin), undefined)
})
