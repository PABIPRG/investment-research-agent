import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { entityPresentation, entityQuestionId } from '../entities/presentation.js'

export const entityToolName = 'confirm_research_entities'
function confirmationSubjects(snapshot: any): any[] {
  const subjects = Array.isArray(snapshot.discussion_subjects)
    ? snapshot.discussion_subjects.map((s: any) => ({ ...s, question_id: s.subject_id }))
    : snapshot.mentions.map((m: any) => ({ ...m, question_id: m.mention_id }))
  return subjects.map((s: any) => ({ ...s, candidates: s.candidates.filter((c: any) => {
    const detail = snapshot.entity_details?.[c.entity_id]
    return detail?.usable_for_confirmation !== false &&
      (detail?.expires_at == null || detail.expires_at * 1000 > Date.now())
  }).map((c: any) => ({ ...c, identifiers: snapshot.entity_details?.[c.entity_id]?.identifiers })) }))
}
export function confirmationQuestions(snapshot: any) {
  return confirmationSubjects(snapshot).filter((m: any) => m.candidates.length && !m.confirmation).map((m: any) => ({
    id: entityQuestionId(m.question_id,m.candidates.map((c:any)=>c.entity_type_code)), header: '确认对象', question: m.merge_reason === 'name_code_conflict' ? `“${m.raw_text}”中的名称与代码对应不同对象，请确认本次要讨论哪一个。` : m.primary_entity_id ? `确认本次讨论对象：${candidateLabel(m.candidates[0])}。这里只确认讨论对象，不创建持续委托。` : `“${m.raw_text}”指的是哪一个对象？这里只确认讨论对象，不创建持续委托。`,
    options: [...m.candidates.map((c: any) => ({ label: candidateLabel(c), description: c.entity_type_code === 'ENTITY_01_01' ? '证券身份；可用于受控沪深 A 股研究。' : c.entity_type_code === 'ENTITY_02_01' ? '上市公司身份；与股票分开记录。' : '确认此对象身份后，可按已接通的工具查询；不创建持续委托。' })), { label: '重新说明对象', description: '不确认本项，继续补充名称或代码。' }],
  }))
}
function candidateLabel(c: any, format: 'current' | 'previous' | 'legacy' = 'current'): string {
  const previousKind = c.entity_type_code === 'ENTITY_01_01' ? '股票' : c.entity_type_code === 'ENTITY_02_01' ? '上市公司' : c.entity_type_code === 'ENTITY_01_02' ? '基金' : c.entity_type_code === 'ENTITY_01_03' ? '指数' : '研究对象'
  const kind = format === 'current' ? entityPresentation(c.entity_type_code).label : previousKind
  const code = c.identifiers?.fund_code || c.identifiers?.index_code || c.entity_id.split(':').at(-1)
  const name = format === 'legacy' ? `${c.canonical_name} · ${kind}` : `${kind} · ${c.canonical_name}`
  return ['ENTITY_01_01', 'ENTITY_02_01', 'ENTITY_01_02', 'ENTITY_01_03'].includes(c.entity_type_code) ? `${name} · ${code}${c.identifiers?.exchange ? ` · ${c.identifiers.exchange}` : ''}` : name
}
export function choicesFromAnswer(snapshot: any, answer: any): Record<string,string> {
  const choices: Record<string,string> = {}
  if (!Array.isArray(answer?.answers)) return choices
  for (const m of confirmationSubjects(snapshot)) {
    const typedId = entityQuestionId(m.question_id,m.candidates.map((c:any)=>c.entity_type_code))
    const entries = answer.answers.filter((a: any) => a.id === m.question_id || a.id === typedId)
    if (entries.length !== 1) continue
    const a = entries[0]
    if (a.custom || !Array.isArray(a.selected) || a.selected.length !== 1) continue
    // 升级前已展示的问题仍可提交；只接受候选对应的完整、唯一标签。
    const matches = m.candidates.filter((c: any) => ['current','previous','legacy'].some(format => candidateLabel(c,format as 'current'|'previous'|'legacy') === a.selected[0]))
    if (matches.length === 1) choices[m.question_id] = matches[0].entity_id
  }
  return choices
}
export function createEntityConfirmationTool(address: string, token: string, ask: (questions: unknown[], exec: ToolRunContext) => Promise<any>): ToolDefinition {
  const pending = new Map<string, Promise<any>>()
  return {
    name: entityToolName, description: '对 resolve_research_scope 返回的快照发起原生选项确认。程序按独立讨论对象生成问题，同一实体的名称、代码和别名只确认一次；保存真实用户回答，不能由模型填写确认结果。自由输入或跳过不确认；本工具不创建委托。',
    parameters: { type: 'object', properties: { snapshot_id: { type: 'string' }, version: { type: 'string' }, reconfirm: {type:'boolean',description:'兼容旧调用；不会重复询问已有有效确认。用户改选时先用原文重新解析明确的新对象。'} }, required: ['snapshot_id','version'], additionalProperties: false },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a,v) => [{ type:'text',text:JSON.stringify(v) }] },
    // 用户确认不可由超时替代。
    timeoutMs: 2147483000,
    async execute(input, exec) {
      const args = input as any; const session = exec.agent?.session.id
      if (!session || !exec.callId || !args || !['snapshot_id,version','reconfirm,snapshot_id,version'].includes(Object.keys(args).sort().join(','))) throw new Error('缺少可信会话或候选快照')
      const body = { session_id: session, snapshot_id: args.snapshot_id, version: args.version }
      const request = async (path: string, payload: unknown) => {
        const response = await fetch(new URL(path,address), { method:'POST', headers:{ Authorization:`Bearer ${token}`,'Content-Type':'application/json' }, body:JSON.stringify(payload), redirect:'error',signal:AbortSignal.any([exec.signal,AbortSignal.timeout(15000)]) })
        const data = await response.json() as any
        if (!response.ok) throw new Error(data.detail || '实体确认暂不可用，请重新查询')
        return data
      }
      const snapshot = await request('/entities/snapshot',body)
      const subjects = confirmationSubjects(snapshot)
      const questions = confirmationQuestions(snapshot)
      const existing = [...new Map(subjects.filter((m:any)=>m.confirmation).map((m:any)=>[m.confirmation.confirmation_id,m.confirmation])).values()]
      if (!questions.length) return existing.length ? { confirmations:existing,mandate_created:false,guidance:'复用本对话仍有效的对象确认；未创建委托。' } : { confirmed:false,guidance:'没有可确认候选，请补充完整名称或代码。' }
      const key = JSON.stringify([session, subjects.map((s:any)=>[s.confirmation?.confirmation_id ?? null,s.candidates.map((c:any)=>[c.entity_id,snapshot.entity_details?.[c.entity_id]?.identity_version ?? null]).sort()]).sort()])
      const waiting = pending.get(key)
      if (waiting) return waiting
      const run = async () => {
        const answer = await ask(questions,exec)
        const choices = choicesFromAnswer(snapshot,answer)
        if (!Object.keys(choices).length) return { confirmed:false,guidance:'未确认任何对象；请根据补充内容重新解析。' }
        const saved=await request('/entities/confirm',{ ...body,choices,source_call:`${exec.callId}:entities` })
        return {...saved,confirmations:[...existing.filter((c:any)=>!saved.confirmations.some((s:any)=>s.entity_id===c.entity_id)),...saved.confirmations]}
      }
      const result = run()
      pending.set(key,result)
      try { return await result } finally { if (pending.get(key) === result) pending.delete(key) }
    },
  }
}
export function nativeEntityQuestion(ctx: Context) {
  return async (questions: unknown[], exec: ToolRunContext) => {
    const callId = ToolCallId(`${exec.callId}:entities`)
    const args = { timeout: -1, questions }
    const { agent, signal } = exec
    // DSH 0.2.2 introduced batch execution (executor), 0.3.0 uses a root
    // registry. Pick the API before calling: retrying could ask the user twice.
    const tools = ctx.tools as unknown as QuestionTools
    let result: QuestionResult | undefined
    if ('setExecutor' in tools || 'setRoot' in tools) {
      const { results } = await tools.execute({
        agent, signal,
        calls: [{ type: 'tool-call', name: 'ask_user_question', id: callId, arguments: JSON.stringify(args) }],
      })
      if (results.length === 1 && results[0].callId === callId) result = results[0].result
    } else {
      result = await tools.execute({ name: 'ask_user_question', callId, rootCallId: exec.rootCallId,
        parent: exec.token, agent, signal, arguments: args })
    }
    if (result?.isError !== false) throw new Error('对象确认未完成，请重试')
    return result.value
  }
}

type QuestionResult = { isError: boolean; value?: unknown }
type QuestionContext = Pick<ToolRunContext, 'agent' | 'signal'>
type QuestionTools =
  | { execute(input: QuestionContext & { name: string; callId: ToolCallId; rootCallId: ToolCallId;
      parent: ToolRunContext['token']; arguments: unknown }): Promise<QuestionResult> }
  | (({ setExecutor: unknown } | { setRoot: unknown }) & {
      execute(input: QuestionContext & {
        calls: { type: 'tool-call'; id: ToolCallId; name: string; arguments: string }[]
      }): Promise<{ results: { callId: ToolCallId; result: QuestionResult }[] }>
    })
