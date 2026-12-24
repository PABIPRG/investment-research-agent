import type { ResolveChatConnection } from './connection.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import '@deepseek-ai/dsh-agent'
import { parseMentions, referenceSnapshot } from '../mandate-reference.js'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'huohuo-mandate-reference': { kind: 'huohuo-mandate-reference'; version: 1 }
  }
}
/** Resolve only the current direct user message, within the existing owner API. No writes. */
export async function prepareMandateReferences(
  text: string,
  load: (id: string) => Promise<unknown>,
) {
  const references = [
    ...new Map(parseMentions(text).map((row) => [JSON.stringify(row.target), row])).values(),
  ]
  if (references.length > 3) throw Error('一条消息最多引用三项委托，请移除部分引用后重试。')
  if (!references.length) return text
  const snapshots = await Promise.all(
    references.map(async (row) => referenceSnapshot(row.target, await load(row.target.mandate))),
  )
  return (
    text +
    '\n\n<huohuo_mandate_context>\n' +
    JSON.stringify({
      purpose:
        '这是本轮提问开始时核对的只读背景快照，后续工具回执优先；写入前须重新查询并由领域程序校验。引用不授权重试、修改、暂停、结束或解决提醒。',
      checked_at: new Date().toISOString(),
      records: snapshots,
    })
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e') +
    '\n</huohuo_mandate_context>'
  )
}
/** The published pre-step signal belongs to the whole turn. Cache reads, never write authority. */
export function createTurnReferenceResolver() {
  const turns = new WeakMap<AbortSignal, Map<string, Promise<string>>>()
  return async (
    signal: AbortSignal,
    messageId: string,
    text: string,
    load: (id: string) => Promise<unknown>,
  ) => {
    signal.throwIfAborted()
    if (!parseMentions(text).length) return text
    let cache = turns.get(signal)
    if (!cache) {
      cache = new Map()
      turns.set(signal, cache)
    }
    const key = messageId + '\0' + text
    let pending = cache.get(key)
    if (!pending) {
      pending = prepareMandateReferences(text, load)
      cache.set(key, pending)
    }
    try {
      return await pending
    } catch (error) {
      cache.delete(key)
      throw error
    }
  }
}
export function installMandateReferences(
  ctx: Context,
  connection: ResolveChatConnection = async () => ({
    api: process.env.HUOHUO_CHAT_API ?? '',
    token: process.env.HUOHUO_USER_TOKEN ?? '',
  }),
) {
  const resolve = createTurnReferenceResolver()
  ctx.on(
    'agent/pre-step',
    async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      const index = decision.messages.findLastIndex((message) => message.source.kind === 'user')
      if (index < 0) return decision
      const message = decision.messages[index]
      const text = message.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
      const mentions = parseMentions(text)
      if (!mentions.length) return decision
      const target = await connection()
      if (!target) throw Error('尚未连接火火，请在设置中连接后再读取委托引用。')
      const load = async (id: string) => {
        const response = await fetch(new URL('/mandates/' + id, target.api), {
          headers: {
            Authorization: `Bearer ${target.token}`,
            ...(mentions.some(({ target }) => target.mandate === id && target.execution)
              ? { 'X-Huohuo-Chat-Session': encodeURIComponent(agent.session.id) }
              : {}),
          },
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        })
        if (!response.ok) throw Error('委托引用暂时无法读取，请稍后重试；未执行研究或修改。')
        return response.json()
      }
      const prepared = await resolve(signal, message.id, text, load)
      const context = createUserMessage({
        source: { kind: 'huohuo-mandate-reference', version: 1 },
        content: [{ type: 'text', text: prepared.slice(text.length).trimStart() }],
      })
      const messages = decision.messages.filter(
        (row) => row.source.kind !== 'huohuo-mandate-reference',
      )
      const current = messages.findLastIndex((row) => row === message)
      messages.splice(current + 1, 0, context)
      return { ...decision, messages }
    },
    { prepend: true },
  )
}
