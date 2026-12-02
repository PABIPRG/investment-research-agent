import type { ReactNode } from 'react'
import { ViewPanels } from '../shared/ViewPanels.js'

/** Retain both views' state; only the active view can be read, focused or operated. */
export function ActivityPanels({
  view,
  recent,
  history,
}: {
  view: 'recent' | 'history'
  recent: ReactNode
  history: ReactNode
}) {
  return (
    <ViewPanels
      active={view}
      panelAttr="data-activity-panel"
      items={[
        { key: 'recent', content: recent },
        { key: 'history', content: history },
      ]}
    />
  )
}
