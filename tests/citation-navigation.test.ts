import test from 'node:test'
import assert from 'node:assert/strict'
import { evidenceKey, previewHref } from '../product/ui/dsh/citation-navigation.js'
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

test('预览只接受回执中的同源详情地址，保留原会话、执行记录和连接范围', () => {
  const path = evidenceHref({ session: 'inherited' }, id, '/records/1') + '&huohuoInstance=fixture'
  const execution = evidenceHref({ execution: 'bb7b9054-a354-4d39-b202-39eb93d30e2f' }, id)
  for (const href of [path, execution]) assert.equal(previewHref(origin + href, origin), href)
  for (const href of [
    'https://example.org' + path,
    'http://user@127.0.0.1:18947' + path,
    path.replace('source-evidence', 'answer-evidence'),
    path + '&session=other',
    path + '&execution=other',
    path + '&token=untrusted',
    path + '&huohuoInstance=other',
    path.replace(id, 'invalid'),
    'javascript:alert(1)',
  ]) assert.equal(previewHref(href, origin), undefined)
})
