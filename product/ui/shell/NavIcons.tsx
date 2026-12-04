import type { ComponentType, ReactNode } from 'react'

/** 侧边栏导航与折叠控件共用的描边图标，风格与既有 PresenceIcon / QueryIcon 一致。 */
const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const

function Frame({ children }: { children: ReactNode }) {
  return <svg {...iconProps}>{children}</svg>
}

export function ChatIcon() {
  return (
    <Frame>
      <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 8.4 8.4 0 0 1-4.1-1L3 20.5l1.2-4.3A8.5 8.5 0 1 1 21 11.5Z" />
    </Frame>
  )
}

export function MandatesIcon() {
  return (
    <Frame>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </Frame>
  )
}

export function ActivityIcon() {
  return (
    <Frame>
      <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
    </Frame>
  )
}

export function InvestmentIcon() {
  return (
    <Frame>
      <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
      <path d="M22 12A10 10 0 0 0 12 2v10Z" />
    </Frame>
  )
}

export function EvolutionIcon() {
  return (
    <Frame>
      <path d="M10 2v6.5L4.5 18a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 8.5V2" />
      <path d="M8.5 2h7" />
      <path d="M7 15h10" />
    </Frame>
  )
}

export function BellIcon() {
  return (
    <Frame>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </Frame>
  )
}

export function PanelToggleIcon({ collapsed }: { collapsed: boolean }) {
  return <Frame>{collapsed ? <path d="m9 18 6-6-6-6" /> : <path d="m15 18-6-6 6-6" />}</Frame>
}

export const NAV_ICONS: Record<string, ComponentType> = {
  '': ChatIcon,
  'huohuo-research': MandatesIcon,
  'huohuo-activity': ActivityIcon,
  'huohuo-investment': InvestmentIcon,
  'huohuo-evolution': EvolutionIcon,
  'huohuo-notifications': BellIcon,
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
