import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HomeEntry } from '../product/ui/shell/home-entry.js'
const history = { ready: true, hasWorkspace: true, sessionId: 'saved', openState: 'open', blank: false }
test('普通入口等待宿主恢复，再且仅再申请一次首页', () => {
  const entry = new HomeEntry(true)
  assert.equal(entry.advance({ ...history, ready: false }), false)
  assert.equal(entry.advance({ ...history, openState: 'loading' }), false)
  assert.equal(entry.advance(history), true)
  assert.equal(entry.getSnapshot(), 'opening')
  assert.equal(entry.advance(history), false)
  entry.advance({ ...history, sessionId: 'home', blank: true })
  assert.equal(entry.getSnapshot(), 'ready')
  assert.equal(entry.advance(history), false)
})
test('恢复的空白会话直接作为首页，不重复创建', () => {
  const entry = new HomeEntry(true)
  assert.equal(entry.advance({ ...history, blank: true }), false)
  assert.equal(entry.getSnapshot(), 'ready')
})
test('定向入口和后续用户导航不会被首页抢占', () => {
  const direct = new HomeEntry(false)
  assert.equal(direct.advance(history), false)
  const entry = new HomeEntry(true)
  entry.advance(history)
  entry.cancel()
  entry.fail()
  assert.equal(entry.getSnapshot(), 'ready')
  assert.equal(entry.advance(history), false)
})
test('首页失败可显式重试，重试前不形成请求循环', () => {
  const entry = new HomeEntry(true)
  entry.advance(history)
  entry.fail()
  assert.equal(entry.getSnapshot(), 'error')
  assert.equal(entry.advance(history), false)
  entry.retry()
  assert.equal(entry.advance(history), true)
})
test('没有工作区时让用户进入已有工作区选择界面', () => {
  const entry = new HomeEntry(true)
  assert.equal(entry.advance({ ...history, hasWorkspace: false, sessionId: undefined }), false)
  assert.equal(entry.getSnapshot(), 'ready')
})
