import page from './shared/Page.module.css'
import panel from './shared/Panel.module.css'
import { SearchInput } from './shared/SearchInput.js'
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
  const { pending } = model.list
  return (
    <>
      {model.loaded &&
        model.selected &&
        !model.current &&
        !error &&
        !model.readingDetail &&
        (model.detailFailure ? (
          <ReadFeedback
            subject="委托详情"
            failure={model.detailFailure}
            error={model.detailFailure.title}
            retry={model.retryDetail}
          />
        ) : (
          <p role="status">暂时找不到这项委托，请刷新后再试。</p>
        ))}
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
            <section className={`${panel.panel} ${cards.panel}`} aria-label="持续跟进">
              <div className={`${panel.toolbar} ${cards.toolbar}`}>
                <div className={page.chips} role="group" aria-label="按委托状态筛选">
                  {Object.entries({
                    all: '全部',
                    needs_action: pending ? '需我处理 ' + pending : '需我处理',
                    tracking: '已启用',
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
                <div className={cards.tools}>
                  <SearchInput
                    compact
                    className={cards.search}
                    aria-label="搜索委托"
                    aria-description="输入证券代码、名称、主题、目标、指标或条件，多个词用空格分开"
                    placeholder="证券代码、名称或委托关键词"
                    autoComplete="off"
                    value={model.query}
                    onChange={(event) => model.setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape' && model.query && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        event.stopPropagation()
                        model.setQuery('')
                      }
                    }}
                  />
                  <TriggerFilter model={model} />
                </div>
              </div>
              <MandateCards model={model} />
            </section>
          )}
          {model.current && <MandateDetail key={model.current.mandate.mandate_id} model={model} />}
        </>
      )}
    </>
  )
}
