import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'

/** An enabled setting is a persistent state, independent of successful execution. */
const tones = { active: 'neutral', muted: 'quiet', warn: 'warning', danger: 'danger' } as const

export function StatusTag({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) {
  return <Tag tone={tones[tone]}>{children}</Tag>
}
