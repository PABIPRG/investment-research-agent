import page from './shared/Page.module.css'
import { MandateDetail } from './mandates/MandateDetail.js'
import { ReadFeedback } from './shared/ReadFeedback.js'
import { MandateLoading, MandateReadEmpty } from './mandates/MandateReadState.js'
import { TriggerFilter } from './mandates/TriggerFilter.js'
import { MandateCards } from './mandates/MandateCards.js'
import cards from './mandates/Cards.module.css'
import type { useMandates } from './mandates/useMandates.js'

export function MandatesPanel({
  model,
  goChat,
}: {
  model: ReturnType<typeof useMandates>
  goChat: () => void
}) {
  const { items, loading, error, filter, setFilter } = model
  return (
    <>
      {model.loaded && model.selected && !model.current && !error && (
        <p role="status">暂时找不到这项委托，请刷新后再试。</p>
      )}
      {!model.loaded ? (
        loading ? (
          <MandateLoading />
        ) : (
          <ReadFeedback
            error={error || '读取失败'}
            failure={model.failure}
            subject="委托记录"
            retry={model.refreshNow}
            retrying={loading || model.refreshing}
          />
        )
      ) : (
        <>
          <ReadFeedback
            error={error}
            failure={model.failure}
            subject="委托记录"
            hasData
            at={model.at}
            retry={model.refreshNow}
            retrying={model.refreshing}
          />
          {!items.length ? (
            <MandateReadEmpty goChat={goChat} />
          ) : (
            <>
              <div className={cards.toolbar}>
                <div className={page.chips} role="group" aria-label="按委托状态筛选">
                  {Object.entries({
                    all: '全部',
                    tracking: '跟进中',
                    paused: '已暂停',
                    ended: '已结束',
                  }).map(([value, label]) => (
                    <button
                      key={value}
                      aria-pressed={filter === value}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <TriggerFilter model={model} />
              </div>
              <MandateCards model={model} />
            </>
          )}
          {model.current && <MandateDetail key={model.current.mandate.mandate_id} model={model} />}
        </>
      )}
    </>
  )
}
