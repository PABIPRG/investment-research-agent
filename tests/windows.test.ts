import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseWindowsProcessIdentity, parseWindowsResourceSnapshot, parseWindowsUserIdentity,
  windowsProcessIdentity, windowsResourceSnapshot, windowsUserIdentity } from '../distribution/windows.js'

const user = 'S-1-5-21-100-200-300-1001'
const resource = () => ({ format: 1, availableKiB: '2097152', processes: [
  { pid: '0', parent: '0', rss: '0' }, { pid: '200', parent: '100', rss: '52428800' },
] })
test('Windows 进程身份保留 owner SID 与准确创建时刻；只有明确无匹配才表示死亡', () => {
  const identity = (created: string) => JSON.stringify({ format: 1, exists: true, sid: user, created })
  assert.equal(parseWindowsProcessIdentity(identity('638980000000000001')), user + ':638980000000000001')
  assert.notEqual(parseWindowsProcessIdentity(identity('638980000000000001')), parseWindowsProcessIdentity(identity('638980000000000002')))
  assert.equal(parseWindowsProcessIdentity('{"format":1,"exists":false}'), null)
  for (const value of [{ format: 1, exists: false, error: 'access denied' }, {}, { format: 1, exists: null },
    { format: 1, exists: true, sid: user, created: 638980000000000001 },
    { format: 1, exists: true, sid: 'unknown', created: '638980000000000001' }]) assert.throws(() => parseWindowsProcessIdentity(JSON.stringify(value)))
  assert.throws(() => parseWindowsProcessIdentity('Access denied'))
})
test('Windows 当前用户必须是 SID；缺失身份不当作通用用户', () => {
  assert.equal(parseWindowsUserIdentity(JSON.stringify({ format: 1, sid: user })), user)
  for (const sid of [null, '', 'user', 'S-1-5\n', 1001]) assert.throws(() => parseWindowsUserIdentity(JSON.stringify({ format: 1, sid })))
})
test('Windows 资源快照使用安全整数，不接受未知、重复 PID 或损坏数据', () => {
  assert.deepEqual(parseWindowsResourceSnapshot(JSON.stringify(resource())), {
    availableBytes: 2 * 2 ** 30,
    processes: [{ pid: 0, parent: 0, rss: 0 }, { pid: 200, parent: 100, rss: 52428800 }],
  })
  for (const patch of [{ availableKiB: null }, { availableKiB: '9007199254740992' }, { availableKiB: '-1' }, { processes: [] }, { processes: [{ pid: 10, parent: 10, rss: 1 }] },
    { processes: [{ pid: 10, parent: 0, rss: -1 }] }, { processes: [{ pid: '01', parent: 0, rss: 1 }] },
    { processes: [{ pid: 10, parent: 0, rss: 1 }, { pid: 10, parent: 0, rss: 2 }] }]) {
    assert.throws(() => parseWindowsResourceSnapshot(JSON.stringify({ ...resource(), ...patch })))
  }
})
test('Windows 只读取可用内存，忽略旧快照总量且不计算占比', () => {
  for (const totalKiB of [undefined, '0', '8388608', '67108864', 'invalid']) {
    const snapshot = parseWindowsResourceSnapshot(JSON.stringify({ ...resource(), totalKiB }))
    assert.equal(snapshot.availableBytes, 2 * 2 ** 30)
    assert.equal('totalBytes' in snapshot, false)
  }
})
test('Windows 探针拒绝任意 PID 文本，非 Windows 不运行外部探针', async () => {
  for (const pid of [0, -1, NaN, Infinity, 1.2, 0x100000000, '1;whoami' as any]) await assert.rejects(windowsProcessIdentity(pid), /PID 无效/)
  if (process.platform !== 'win32') {
    await assert.rejects(windowsUserIdentity(), /Windows 本机/)
    await assert.rejects(windowsResourceSnapshot(), /Windows 本机/)
  }
})
test('Windows 本机探针提供可读当前进程、SID和资源；查询不存在 PID 成功返回 null', { skip: process.platform !== 'win32' }, async () => {
  const sid = await windowsUserIdentity(), identity = await windowsProcessIdentity(process.pid)
  assert.ok(identity?.startsWith(sid + ':'))
  const [a, b] = await Promise.all([windowsResourceSnapshot(), windowsResourceSnapshot()])
  assert.deepEqual(a, b)
  assert.ok(a.processes.some(row => row.pid === process.pid))
  assert.ok(a.availableBytes >= 0)
  // PID zero is the Windows idle process, not a safe absent-PID fixture.
  assert.equal(await windowsProcessIdentity(0xffffffff), null)
})
