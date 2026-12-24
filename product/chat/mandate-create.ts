import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createHash } from 'node:crypto'
import { businessApi, cancelled, confirmBusiness, type Ask } from './business-tools.js'
import { describeContactRule } from './contact-rule-schema.js'
import { isIndexScope, pointRuleReady } from '../index-alert.js'
import { turnBoundary } from './turn-boundary.js'

// 保持数组和字符串原样。字段排列可能随模型再次生成参数而变化。
function definitionKey(input: unknown) {
  return JSON.stringify(input, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
}

function instructionOf(agent: NonNullable<ToolRunContext['agent']>) {
  // 同一轮可以追加用户指令。运行上下文、工具回复和问答回传都不构成新指令。
  const message = agent.session
    .deriveMessages?.()
    .findLast((row) => row.role === 'user' && row.source?.kind === 'user')
  if (message?.id) return 'message:' + createHash('sha256').update(message.id).digest('hex')
  const seq = turnBoundary(agent.ctx, agent.session)?.openTurnStartSeq
  if (seq != null && Number.isSafeInteger(seq) && seq >= 0) return 'turn:' + seq
  // 没有可信消息或轮次时沿用原调用身份，不用对象确认代替用户的保存意图。
  return undefined
}

const unavailable = {
  ok: false,
  error: 'preflight_unavailable',
  guidance: '暂时无法核对委托和保存记录。本次未提交，请先查询已有委托。',
}
const unknownSubmission = (key: string) => ({
  ok: false,
  error: 'submission_unknown',
  request_key: key,
  guidance: '尚未确定是否保存。请核对原委托，不要自动再次提交。',
})

function receipt(data: any) {
  return (
    typeof data?.mandate?.mandate_id === 'string' &&
    /^MND_[a-f0-9]{32}$/.test(data.mandate.mandate_id)
  )
}

function rejection(error: unknown) {
  const e = error as { http_status?: number; message?: string }
  if (e?.http_status !== 400 && e?.http_status !== 409 && e?.http_status !== 403) return
  return {
    ok: false,
    http_status: e.http_status,
    error:
      e.http_status === 400 ? 'invalid_request' : e.http_status === 409 ? 'conflict' : 'forbidden',
    detail: e.message,
    guidance: '本次未保存。先说明原因，核对对象、条件或原回执，不要重复请求保存。',
  }
}

export function disclosureScope(operation?: string) {
  return operation === 'announcements'
    ? '研究资料：近 30 日的沪深公司公告清单，只核对标题、发布时间和原文链接，不读取正文。\n'
    : ''
}

export function mandateCreator(address: string, token: string, ask?: Ask) {
  const api = businessApi(address, token)
  const pending = new Map<string, Promise<unknown>>()
  const definitions = new Map<string, string>()
  // 已受理和提交结果未知都只能继续核对。回执与当前状态始终从业务库读取。
  type Blocked = typeof cancelled | typeof unavailable | ReturnType<typeof unknownSubmission>
  const blocked = new Map<string, Blocked>()

  return async (input: unknown, exec: ToolRunContext, callKey: string) => {
    const agent = exec.agent!
    const source = instructionOf(agent)
    const requestKey = source ? callKey + ':' + source : callKey
    const definition = definitionKey(input)
    const intent = createHash('sha256')
      .update(JSON.stringify([agent.session.id, source ?? callKey, definition]))
      .digest('hex')
    if (definitions.has(requestKey) && definitions.get(requestKey) !== intent)
      throw new Error('同一调用身份不能改写委托定义，请核对原回执')
    definitions.set(requestKey, intent)
    if (definitions.size > 200) definitions.delete(definitions.keys().next().value!)
    const running = pending.get(intent)
    if (running) return running
    const prior = blocked.get(intent)
    if (prior === cancelled) return cancelled
    const args = JSON.parse(definition)
    const body = {
      ...args,
      request_key: requestKey,
      session_id: agent.session.id,
      source_message_ref: source,
    }

    const block = (outcome: Blocked) => {
      blocked.set(intent, outcome)
      if (blocked.size > 200) blocked.delete(blocked.keys().next().value!)
      return outcome
    }
    const run = async () => {
      let preview
      try {
        preview = await api('/mandates/preflight', exec, body)
      } catch (error) {
        return prior ?? rejection(error) ?? unavailable
      }
      if (
        preview?.status === 'saved' &&
        receipt(preview.data) &&
        typeof preview.request_key === 'string' &&
        preview.request_key
      ) {
        block(unavailable)
        return {
          ok: true,
          reused: true,
          http_status: 200,
          request_key: preview.request_key,
          data: preview.data,
          guidance: '这项请求已有保存回执。本次未新建，按返回的当前状态说明进展。',
        }
      }
      if (prior) return prior
      const index = isIndexScope(args.scope)
      if (preview?.status !== 'ready' || Object.keys(preview).length !== (index ? 2 : 1) || exec.signal.aborted)
        return unavailable
      if (index && (typeof preview.index_label !== 'string' || !preview.index_label.trim() ||
                    !pointRuleReady(args.contact_rule))) return unavailable

      const question = index
        ? `保存指数提醒？\n${describeContactRule(args.contact_rule, preview.index_label)}\n提醒遵循已设置的渠道、总开关和静默时间。\n目标：${args.goal}\n备注：${args.contact_note}`
        : `保存这项持续委托？（这是保存授权，研究对象已确认）\n目标：${args.goal}\n${disclosureScope(args.scope?.operation)}约定：${args.contact_note}\n${describeContactRule(args.contact_rule, preview.index_label)}\n按保存规则执行检查或研究；需要模型的研究会产生调用；提醒按提醒方式中的总开关、渠道与静默时间发送。`
      if (!(await confirmBusiness(ask, exec, question))) return block(cancelled)
      try {
        const data = await api('/mandates', exec, body)
        if (receipt(data)) {
          block(unavailable)
          return { ok: true, http_status: 201, request_key: requestKey, data }
        }
      } catch (error) {
        const rejected = rejection(error)
        if (rejected) return rejected
      }
      return block(unknownSubmission(requestKey))
    }
    const result = run()
    pending.set(intent, result)
    try {
      return await result
    } finally {
      pending.delete(intent)
    }
  }
}
