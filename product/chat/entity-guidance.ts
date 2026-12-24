import {
  directoryIssues,
  directoryMessage,
  directoryQuestionId,
} from '../entities/directory-issues.js'

type Subject = {
  question_id: string
  raw_text: string
  confirmation?: unknown
  lookup_status?: string
  directory_issues?: unknown
  hadCandidates?: boolean
  candidates: { entity_type_code: string; identifiers?: { exchange?: string } }[]
}

export function blockedDirectory(subject: Subject) {
  return !subject.confirmation &&
    !subject.hadCandidates &&
    !subject.candidates.length &&
    subject.lookup_status === 'unavailable'
    ? directoryIssues(subject.directory_issues)
    : []
}

export function directoryRecovery(subjects: Subject[]) {
  const affected = subjects.filter((s) => blockedDirectory(s).length)
  if (!affected.length) return
  const issues = affected.flatMap(blockedDirectory)
  const available = subjects.filter((s) => s.confirmation || s.candidates.length).length
  const names = affected.map((s) => s.raw_text).join('、')
  return {
    omit: new Set(affected.map((s) => s.question_id)),
    question: {
      id: directoryQuestionId(issues),
      header: '证券名录',
      question:
        directoryMessage(issues) + '，暂时无法核对' + (/^\d/.test(names) ? ' ' : '') + names + '。',
      options: [
        {
          label: '重新匹配',
          description: '点上方「去配置」或到「设置 → 资料源」调整后，再核对这份名单。',
        },
        {
          label: available ? '先看其他证券' : '暂时跳过',
          description: available
            ? '跳过受影响的 ' + affected.length + ' 项，继续核对其余 ' + available + ' 项。'
            : '这次不确认受影响的证券。',
        },
      ],
    },
  }
}

export function selectedLabel(answer: any, id: string) {
  const rows = Array.isArray(answer?.answers) ? answer.answers.filter((a: any) => a?.id === id) : []
  if (
    rows.length !== 1 ||
    rows[0].custom ||
    !Array.isArray(rows[0].selected) ||
    rows[0].selected.length !== 1
  )
    return
  return rows[0].selected[0]
}

// This only indicates a choice of listings, never that they share an issuer.
export function mixedListings(s: Subject) {
  const exchanges = new Set(
    s.candidates
      .filter((c) => c.entity_type_code === 'ENTITY_01_01')
      .map((c) => c.identifiers?.exchange),
  )
  return exchanges.has('HKEX') && (exchanges.has('SSE') || exchanges.has('SZSE'))
}
export const disclosureQuestion = {
  id: 'hh-disclosures:v1',
  header: '研究范围',
  question: '本轮公告和财报查哪些市场？',
  options: [
    {
      label: '核对两地披露',
      description: '只在核实为同一家公司且资料源允许时，补充另一市场的披露。',
    },
    {
      label: '只看所选市场',
      description: '每只股票只查所选市场。行情始终按选中的证券和币种查询。',
    },
  ],
}
