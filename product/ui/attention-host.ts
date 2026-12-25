import type { ProductConnection, ProductConnectionResolver } from './product-connection.js'
/** DSH owns questions/approvals. This adapter only observes their public Host APIs. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import '@deepseek-ai/dsh-user-questions'
import '@deepseek-ai/dsh-user-approval'
import { randomUUID } from 'node:crypto'
type Pending = {
  session_id: string
  interaction_id: string
  kind: string
  title: string
  body: string
}
const questionBrief = (questions: readonly { question: string }[]) =>
  questions
    .map((q) => q.question.split(/\r?\n/)[0])
    .join('；')
    .slice(0, 180) || '回到原对话查看具体问题。'
export function installAttentionHost(
  ctx: Context,
  resolve?: ProductConnectionResolver,
  sharedInstance = false,
) {
  const live = new Map<string, Pending>()
  const base = process.env.HUOHUO_CHAT_API,
    token = process.env.HUOHUO_USER_TOKEN
  if (!resolve && (!base || !token)) return
  let busy = false
  const send = async (connection: ProductConnection, items: Pending[], observed: string[]) => {
    const web = ctx.get('webApp' as any) as { getAdvertisedUrl(): string } | undefined
    const origin = web?.getAdvertisedUrl() || process.env.HUOHUO_CHAT_WEB_ORIGIN || ''
    const response = await fetch(new URL('/notifications/attention/sessions', connection.api), {
      method: 'POST',
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, observed, origin }),
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) throw Error('待处理事项同步暂不可用')
  }
  const changed = new Set<SessionId>()
  const watching = new Set<SessionId>()
  const sync = async (connection: ProductConnection, sessions: SessionId[]) => {
    const items = new Map<string, Pending>()
    const observed: string[] = []
    for (const id of sessions) {
      try {
        using snapshot = await ctx.sessionQuery.observeSession(id, {
          projectionMode: 'all',
          signal: AbortSignal.timeout(5000),
        })
        const questions = snapshot.projections?.values.userQuestions
        if (!questions) continue
        const rows = questions.active.map((q) => {
          const plan = q.questions.some((x) => x.intent?.kind === 'plan-review')
          return {
            session_id: id,
            interaction_id: String(q.callId),
            kind: plan ? 'plan-review' : 'question',
            title: plan ? '有个研究方案等你确认' : '火火有个问题等你回答',
            body: questionBrief(q.questions),
          }
        })
        if (rows.length) watching.add(id)
        else watching.delete(id)
        observed.push(id)
        for (const row of rows) items.set(id + ':' + row.interaction_id, row)
      } catch {
        /* Partial reads never resolve existing attention. */
      }
    }
    for (const [key, row] of live) if (observed.includes(row.session_id)) items.set(key, row)
    if (observed.length) await send(connection, [...items.values()], observed)
  }
  const poll = async (id?: SessionId) => {
    if (id) changed.add(id)
    if (busy) return
    busy = true
    const requested = [...changed]
    changed.clear()
    try {
      const connection = resolve ? await resolve() : { api: base!, token: token! }
      if (!connection) return
      if (requested.length) {
        for (let start = 0; start < requested.length; start += 100)
          await sync(connection, requested.slice(start, start + 100))
        return
      }
      const records = await ctx.sessionQuery.listSessions(AbortSignal.timeout(8000))
      const response = await fetch(new URL('/notifications/attention', connection.api), {
        headers: { Authorization: `Bearer ${connection.token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok && !sharedInstance) {
        const pending = (await response.json()) as { items: { session_id?: string }[] }
        const existing = new Set(records.map((r) => String(r.header.id)))
        const removed = [
          ...new Set(
            pending.items
              .map((r) => r.session_id)
              .filter((id): id is string => !!id && !existing.has(id)),
          ),
        ]
        for (let start = 0; start < removed.length; start += 100)
          await send(connection, [], removed.slice(start, start + 100))
      }
      const ids = records
        .filter((r) => r.formatStatus !== 'migration-required')
        .map((r) => r.header.id)
      for (const id of watching) if (!ids.includes(id)) watching.delete(id)
      for (let start = 0; start < ids.length; start += 100) {
        await sync(connection, ids.slice(start, start + 100))
        if (changed.size) {
          const urgent = [...changed].slice(0, 100)
          for (const id of urgent) changed.delete(id)
          await sync(connection, urgent)
        }
      }
      if (!records.length) await send(connection, [], [])
    } catch {
      /* Keep durable pending state. No model calls or transport retries are created here. */
    } finally {
      busy = false
      if (changed.size) void poll()
    }
  }
  // A live request can finish just before DSH records its durable answer.
  ctx.on(
    'session/event',
    (session, event) => {
      if (
        (event.type === 'tool/result' && watching.has(session.id)) ||
        (event.type === 'user/message' && event.data.source.kind === 'user-question-reply')
      )
        void poll(session.id)
    },
    { global: true },
  )
  ctx.on(
    'user-questions/request',
    async (req, next) => {
      if (!req.agent) return next()
      const id = req.agent.id,
        call = String(req.wait?.callId || randomUUID()),
        key = id + ':' + call
      const plan = req.questions.some((q) => q.intent?.kind === 'plan-review')
      live.set(key, {
        session_id: id,
        interaction_id: call,
        kind: plan ? 'plan-review' : 'question',
        title: plan ? '有个研究方案等你确认' : '火火有个问题等你回答',
        body: questionBrief(req.questions),
      })
      void poll(id)
      try {
        return await next()
      } finally {
        live.delete(key)
        void poll(id)
      }
    },
    true,
  )
  ctx.on(
    'approval/request',
    async (req, next) => {
      const id = req.agent.id,
        call = String(req.callId || randomUUID()),
        key = id + ':' + call
      live.set(key, {
        session_id: id,
        interaction_id: call,
        kind: 'approval',
        title: '有项操作需要你确认',
        body: '火火正在等待你的批准，请回到原对话核对操作内容。',
      })
      void poll(id)
      try {
        return await next()
      } finally {
        live.delete(key)
        void poll(id)
      }
    },
    true,
  )
  ctx.effect(() => {
    const timer = setInterval(() => void poll(), 3000)
    void poll()
    return () => clearInterval(timer)
  }, '火火待交互事项同步')
}
