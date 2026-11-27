import { useState } from 'react'
import { MandatesPage } from '../Mandates.js'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { QueryPage } from './QueryPage.js'
export function ResearchPage({ goChat }: { goChat: () => void }) {
  const [view, setView] = useState<'ongoing' | 'once'>('ongoing')
  const switcher = (
    <ViewSwitch
      label="研究记录类型"
      value={view}
      options={{ ongoing: '持续跟进', once: '一次性研究' }}
      onChange={setView}
    />
  )
  return view === 'once' ? (
    <QueryPage goChat={goChat} switcher={switcher} />
  ) : (
    <MandatesPage goChat={goChat} switcher={switcher} />
  )
}
