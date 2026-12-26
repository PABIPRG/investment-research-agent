import { DetailPanel } from '../DetailPanel.js'
import { DataSourcesSection } from '../data-sources/DataSourcesSection.js'
import { AgreementPanel } from '../data-sources/AgreementPanel.js'

export type StrategySources =
  | { kind: 'configure' }
  | { kind: 'manage'; target?: string }
  | { kind: 'recommend'; targets: string[] }

export function StrategySourcePanel({
  sources,
  configure,
  close,
  refresh,
}: {
  sources: StrategySources
  configure: () => void
  close: () => void
  refresh: () => void
}) {
  if (sources.kind === 'configure')
    return (
      <DetailPanel
        title="配置资料源"
        deferReminders
        close={() => {
          close()
          refresh()
        }}
      >
        <DataSourcesSection />
      </DetailPanel>
    )
  return (
    <AgreementPanel
      kind="strategy"
      target={sources.kind === 'manage' ? sources.target : undefined}
      recommend={sources.kind === 'recommend' ? sources.targets : undefined}
      configure={configure}
      close={close}
      saved={refresh}
    />
  )
}
