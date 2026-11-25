import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Instance } from './instance.js'

/** Probe DSH's actual settings owner, never pre-accept its welcome notice or submit model credentials. */
export async function verifyDshSettings(authenticatedUrl: string, config: Instance): Promise<void> {
  const signal = AbortSignal.timeout(10_000)
  const auth = await fetch(authenticatedUrl, { redirect: 'manual', signal })
  const cookie = auth.headers.get('set-cookie')?.split(';')[0]
  await auth.body?.cancel()
  if (!cookie) throw new Error('DSH 本机认证交换核验失败')
  const call = async (method: string, args: unknown) => {
    const response = await fetch(new URL(`/api/settings/${method}`, authenticatedUrl), {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, redirect: 'error', signal,
      body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: `settings/${method}`, payload: { args } }),
    })
    if (!response.ok) throw new Error('DSH 设置通道核验失败')
    const result = (await response.json() as any).result
    if (result?.ok !== true) throw new Error('DSH 设置通道拒绝核验；保留实例与用户配置')
    return result.value
  }
  const description = await call('describe', {})
  const general = description.namespaces?.find((row: any) => row.ns === 'ui-settings-general')
  if (description.writable !== true || !general) throw new Error('DSH 设置接口缺失或不可写')
  const patch = await readFile(join(config.dsh_home, 'profiles/huohuo-chat/cordis.patch.yml'), 'utf8')
  // An empty operation catches cross-install module identity failures. Existing user patches are never rewritten by this check.
  if (patch.trim() === '[]') await call('mutate', { ns: 'ui-settings-general', ops: [], expectedRevision: general.revision })
}
