/** 受控生成结果适配 DSH 的公开交付协议；不开放任意 present 路径。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { turnBoundary } from './turn-boundary.js'
import '@deepseek-ai/dsh-tool-present/types'
import type { ResearchFile } from './deliverable-tools.js'

export function deliveryRecorder(ctx: Context) {
  const pending = new WeakMap<object, ResearchFile>()
  ctx.on('tools/result', (exec, result) => {
    const file = pending.get(exec)
    pending.delete(exec)
    if (!file || result.isError || !exec.agent) return
    const session = exec.agent.session
    const turn = turnBoundary(ctx, session)
    if (turn?.openTurnStartSeq == null || !Number.isSafeInteger(turn.lastTurn)) return
    const report = file.content_kind === 'report'
    const label = file.file_path.endsWith('.svg') ? '矢量图' : report ? '研究报告' : file.content_kind === 'evidence' ? '原始资料' : '模型整理'
    exec.agent.session.append('deliverables/presented', {
      turn: turn.lastTurn, callId: exec.callId,
      files: [
        { path: file.file_path, description: `${label} · ${file.bytes} 字节 · 使用下载保存副本` },
        { path: file.metadata_path, description: report ? '报告内容、获准的资料来源、生成时间与限制' : '获准的来源说明、生成时间、字段单位与限制' },
      ],
    })
    return undefined
  })
  return (exec: ToolRunContext, file: ResearchFile) => { pending.set(exec, file) }
}
