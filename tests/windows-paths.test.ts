import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateArchiveName } from '../distribution/bootstrap/artifact.js'
test('Windows 解包拒绝 ADS、设备名、尾随点空格与逃逸，允许普通中文文件', () => {
  for (const name of ['../outside', 'C:/outside', 'a\\b', 'a/file:stream', 'NUL.txt', 'a/COM1.dll', 'a/con .txt', 'a/file.', 'a/file ', 'a/CONOUT$', 'a/f?le', 'a/LPT¹.txt']) {
    assert.throws(() => validateArchiveName(name, 'win32'), /路径|名称/)
  }
  for (const name of ['python/python.exe', '中文目录/a file.txt', 'package/COM10.txt', 'python/Lib/']) validateArchiveName(name, 'win32')
})
