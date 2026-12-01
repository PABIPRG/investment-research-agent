import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, stat, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as DomainStorage from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { initializeConversationWorkspace } from '../product/dsh-plugin/workspace.js'

async function registry(root: string) {
  const ctx = new Context()
  const history: any[] = []
  const live: any[] = []
  ctx.provide('sessionPersistence', { list: async () => history })
  ctx.provide('sessions', { list: () => live })
  const fibers = [ctx.plugin(Storage)]
  await fibers[0]
  fibers.push(ctx.plugin(JsonStorage, { root: join(root, 'registry') }))
  await fibers.at(-1)
  fibers.push(ctx.plugin(DomainStorage, { backend: 'json' }))
  await fibers.at(-1)
  fibers.push(ctx.plugin(WorkspaceRegistry))
  await fibers.at(-1)
  return { value: ctx.workspaceRegistry, history, live,
    close: async () => { for (const fiber of fibers.reverse()) await fiber.dispose() } }
}

test('headless first use registers a private directory and restart reuses its identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-workspace-'))
  let host = await registry(root)
  try {
    const data = join(root, 'profile/huohuo-data')
    const first = await initializeConversationWorkspace(host.value, data)
    assert.ok(first)
    assert.equal(first.path, await realpath(join(data, 'conversation-workspace')))
    assert.equal((await stat(first.path)).isDirectory(), true)
    if (process.platform !== 'win32') assert.equal((await stat(first.path)).mode & 0o777, 0o700)
    const again = await Promise.all(Array.from({length: 3}, () => initializeConversationWorkspace(host.value, data)))
    assert.ok(again.every(item => item?.id === first.id))
    await writeFile(join(first.path, 'retained.txt'), 'keep')
    await host.close(); host = await registry(root)
    assert.equal((await initializeConversationWorkspace(host.value, data))?.id, first.id)
    assert.equal(host.value.list().length, 1)
    await host.value.delete(first.id)
    assert.equal(await initializeConversationWorkspace(host.value, data), undefined)
    assert.equal((await stat(join(first.path, 'retained.txt'))).isFile(), true)
  } finally { await host.close(); await rm(root, {recursive:true, force:true}) }
})

test('existing workspace and session history prevent automatic replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-workspace-'))
  const host = await registry(root)
  try {
    const path = join(root, 'chosen'); await mkdir(path)
    const chosen = await host.value.create(path, 'Existing')
    assert.equal(await initializeConversationWorkspace(host.value, join(root, 'new-data')), undefined)
    assert.equal(host.value.list()[0].id, chosen.id)
    await assert.rejects(stat(join(root, 'new-data')), {code:'ENOENT'})
    await host.value.delete(chosen.id)
    host.live.push({ header: { id: 'live' } })
    assert.equal(await initializeConversationWorkspace(host.value, join(root, 'new-data')), undefined)
    host.live.length = 0
    host.history.push({ header: { id: 'stored' } })
    assert.equal(await initializeConversationWorkspace(host.value, join(root, 'new-data')), undefined)
  } finally { await host.close(); await rm(root, {recursive:true, force:true}) }
})

test('directory failure is actionable and retry keeps DSH registration consistent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'huohuo-workspace-'))
  const host = await registry(root)
  const data = join(root, 'blocked')
  try {
    await writeFile(data, 'not a directory')
    await assert.rejects(initializeConversationWorkspace(host.value, data), /对话工作区.*重试/)
    assert.equal(host.value.list().length, 0)
    await rm(data)
    assert.ok(await initializeConversationWorkspace(host.value, data))
    assert.equal(host.value.list().length, 1)
  } finally { await host.close(); await rm(root, {recursive:true, force:true}) }
})
