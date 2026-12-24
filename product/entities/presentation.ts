import { entityTypes } from './presentation.generated.js'
export type EntityTypeCode = keyof typeof entityTypes
export type EntityFamily = 'ENTITY_01' | 'ENTITY_02' | 'ENTITY_03' | 'ENTITY_04' | 'ENTITY_05' | 'ENTITY_06' | 'unknown'
export function entityPresentation(code: string | undefined) {
  const item = code && Object.hasOwn(entityTypes,code) ? entityTypes[code as EntityTypeCode] : undefined
  return item ? {label:item.label,icon:item.icon,family:item.parent as EntityFamily} : {label:'研究对象',icon:'search' as const,family:'unknown' as const}
}

// DSH persists opaque question IDs and exposes them on PendingQuestion. No option schema fork.
const prefix = 'hh-entity-v1:'
export function entityQuestionId(subject: string, types: readonly string[]) {
  return `${prefix}${encodeURIComponent(subject)}:${types.join(',')}`
}
export function parseEntityQuestionId(id: string): { subject: string; types: string[] } | undefined {
  if (!id.startsWith(prefix) || id.length > 2000) return
  const split = id.indexOf(':',prefix.length)
  if (split < 0) return
  try {
    const subject=decodeURIComponent(id.slice(prefix.length,split)),types=id.slice(split+1).split(',')
    if (!subject || types.length>8 || !types.every(t=>/^ENTITY_\d{2}_\d{2}$/.test(t))) return
    return {subject,types}
  } catch { return }
}
