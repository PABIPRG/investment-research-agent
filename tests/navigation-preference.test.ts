import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createNavigationPreference,
  navigationMode,
} from '../product/ui/shell/navigation-preference.js'
import { arrivalOffset } from '../product/ui/shell/arrival-layout.js'

function storage(initial: string | null = null) {
  let value = initial
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next
    },
  }
}

test('导航位置默认沿用左侧，合法旧值恢复，非法值不会破坏布局', () => {
  for (const value of [null, 'broken', '"top"'])
    assert.equal(createNavigationPreference(storage(value)).getSnapshot().position, 'left')
  assert.equal(createNavigationPreference(storage('top')).getSnapshot().position, 'top')
})

test('切换同步通知所有视图，重新创建偏好时恢复上次选择', () => {
  const disk = storage(),
    owner = createNavigationPreference(disk)
  const seen: string[] = []
  const stop = owner.subscribe(() => seen.push(owner.getSnapshot().position))
  owner.set('top')
  assert.deepEqual(seen, ['top'])
  assert.equal(createNavigationPreference(disk).getSnapshot().position, 'top')
  stop()
  owner.set('left')
  assert.deepEqual(seen, ['top'])
})

test('存储被拒绝时仍能切换，并明确返回临时状态；重试可恢复保存', () => {
  let blocked = true
  const disk = storage()
  const owner = createNavigationPreference({
    ...disk,
    setItem: (key, value) => {
      if (blocked) throw Error('storage denied')
      disk.setItem(key, value)
    },
  })
  owner.set('top')
  assert.deepEqual(owner.getSnapshot(), { position: 'top', saved: false })
  blocked = false
  owner.set('top')
  assert.deepEqual(owner.getSnapshot(), { position: 'top', saved: true })
  assert.equal(createNavigationPreference(disk).getSnapshot().position, 'top')
})

test('无法读取存储时可用；其他标签页的变更可同步且清空后回到默认', () => {
  const unavailable = createNavigationPreference({
    getItem: () => {
      throw Error()
    },
    setItem: () => {
      throw Error()
    },
  })
  unavailable.set('top')
  assert.equal(unavailable.getSnapshot().position, 'top')
  const disk = storage('top'),
    owner = createNavigationPreference(disk)
  disk.setItem('', 'left')
  owner.reload()
  assert.equal(owner.getSnapshot().position, 'left')
})

test('窄屏回退菜单而不覆盖位置或收起偏好，放宽后恢复', () => {
  assert.equal(navigationMode('left', false, false), 'wide')
  assert.equal(navigationMode('left', false, true), 'collapsed')
  assert.equal(navigationMode('top', false, true), 'top')
  for (const position of ['top', 'left'] as const)
    assert.equal(navigationMode(position, true, true), 'top')
  assert.equal(navigationMode('left', false, true), 'collapsed')
})

test('高窗口下欢迎区与输入框居中下移，短窗口仍避开账户区', () => {
  const group = { arrivalHeight: 280, composerHeight: 140, accountBottom: 142 }
  const short = arrivalOffset({ ...group, bodyHeight: 650 })
  const tall = arrivalOffset({ ...group, bodyHeight: 890 })
  assert.ok(tall > short + 50)
  assert.ok(short >= group.accountBottom + 24)
  assert.ok(tall + group.arrivalHeight + group.composerHeight <= 890 - 24)
})

test('快捷问题换行后按整组高度居中，账户摘要仍有间距', () => {
  const group = { bodyHeight: 800, arrivalHeight: 136, composerHeight: 120, accountBottom: 90 }
  const quick = { ...group, quickHeight: 80 }
  assert.equal(arrivalOffset(quick), arrivalOffset(group) - 40)
  assert.equal(arrivalOffset({ ...quick, bodyHeight: 430 }), group.accountBottom + 24)
})
