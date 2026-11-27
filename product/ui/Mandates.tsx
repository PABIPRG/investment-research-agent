import page from './shared/Page.module.css'
import business from './Business.module.css'
import { MandateDetail } from './mandates/MandateDetail.js'
import { ReadFeedback } from './shared/ReadFeedback.js'
import { MandateLoading, MandateReadEmpty } from './mandates/MandateReadState.js'
import read from './mandates/MandateReadState.module.css'
import { TriggerFilter } from './mandates/TriggerFilter.js'
import { MandateCards } from './mandates/MandateCards.js'
import cards from './mandates/Cards.module.css'
import { useMandates } from './mandates/useMandates.js'
import type { ReactNode } from 'react'
export function MandatesPage({ goChat, switcher }: { goChat: () => void; switcher: ReactNode }) {
  const model = useMandates()
  const { items, loading, busy, error, filter, setFilter } = model
  const pendingBaseline = items.filter(
    (x) => !x.baseline && x.requires_comparison_baseline !== false,
  ).length
  return (
    <main className={`${page.surface} ${business.page} ${cards.page}`}>
      <header className={`${page.header} ${business.header}`}>
        <div>
          <h1>我的委托</h1>
          {model.loaded ? (
            <p className={business.note}>
              {items.filter((x) => x.mandate.status === 'tracking').length} 项跟踪
              {pendingBaseline > 0 && ` · ${pendingBaseline} 项待建立研究基准`}
            </p>
          ) : (
            <div className={read.summary} aria-hidden="true">
              {loading ? (
                <span className={read.bar} />
              ) : (
                <span className={business.note}>委托记录暂时无法读取</span>
              )}
            </div>
          )}
        </div>
        <div className={business.tools}>
          <button
            onClick={model.refreshNow}
            disabled={loading || model.refreshing || busy}
            aria-busy={model.refreshing}
          >
            <span
              className={read.refreshIcon}
              data-refreshing={model.refreshing || undefined}
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24">
                <path d="M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-2l2 3M4 16l2 3a7 7 0 0 0 12-2" />
              </svg>
            </span>
            刷新记录
          </button>
          <span className={page.srOnly} role="status">
            {model.refreshing ? '正在更新，你可以继续查看当前内容。' : ''}
          </span>
        </div>
      </header>
      {switcher}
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
    </main>
  )
}
