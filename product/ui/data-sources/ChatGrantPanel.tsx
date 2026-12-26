import { capabilityLabels, grantSummary, markets, type Preview } from '../../source-agreements.js'

export function ChatGrantPanel({
  plan: p,
}: {
  plan: Extract<Preview['plan'], { operation: 'grant_chat' }>
}) {
  return (
    <>
      <p>
        {(markets[p.market] ?? p.market) + ' · ' + (capabilityLabels[p.capability] ?? p.capability)}
        。对话需要把查询结果发送给模型并写入对话历史。不会因此打开明细留存、后台任务或通知。
      </p>
      <p>{grantSummary(p.grants)}</p>
    </>
  )
}
