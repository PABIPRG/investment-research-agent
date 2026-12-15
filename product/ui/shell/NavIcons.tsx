import type { ComponentType } from 'react'
import {
  IconAlarmClockOutlineRegular,
  IconChecklistOutlineRegular,
  IconClockOutlineRegular,
  IconDataOutlineRegular,
  IconFlatListOutlineRegular,
  IconGaugeOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'

export const NAV_ICONS: Record<string, ComponentType<{ size?: number }>> = {
  '': IconFlatListOutlineRegular,
  'huohuo-research': IconChecklistOutlineRegular,
  'huohuo-activity': IconClockOutlineRegular,
  'huohuo-investment': IconDataOutlineRegular,
  'huohuo-evolution': IconGaugeOutlineRegular,
  'huohuo-notifications': IconAlarmClockOutlineRegular,
}

export function PresenceIcon({ quiet }: { quiet: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none">
      <path
        d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.8" />
      {quiet && (
        <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  )
}
