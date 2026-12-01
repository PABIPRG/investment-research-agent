import panel from '../shared/Panel.module.css'
import css from './MandateReadState.module.css'
import cards from './Cards.module.css'

/** Visual placeholders carry no business counts or pretend research progress. */
export function MandateLoading() {
  return (
    <section className={css.loading} aria-label="委托列表" aria-busy="true">
      <div className={css.status} role="status">
        <span className={css.dot} aria-hidden="true" />
        正在加载委托
      </div>
      <div className={css.skeleton} aria-hidden="true">
        <div className={css.toolbar}>
          <span className={css.bar} />
          <span className={css.bar} />
          <span className={css.bar} />
        </div>
        <div className={cards.grid}>
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <div className={`${cards.card} ${css.placeholder}`} key={row}>
              <div className={css.placeholderTitle}>
                <span className={css.bar} />
                <span className={css.bar} />
              </div>
              <div className={css.placeholderGoal}>
                <span className={css.bar} />
                <span className={css.bar} />
              </div>
              {[0, 1, 2].map((line) => (
                <div className={css.placeholderLine} key={line}>
                  <span className={css.bar} />
                  <span className={css.bar} />
                </div>
              ))}
              <div className={css.placeholderFoot}>
                <span className={css.bar} />
                <span className={css.bar} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

const examples = [
  {
    title: '盯价与异动提醒',
    sample: '“600519 跌破 1400 元或放量异动时提醒我”',
  },
  {
    title: '财报与公告跟进',
    sample: '“持续跟踪 300750 的定期报告与重大公告”',
  },
  {
    title: '盘前 / 盘后简报',
    sample: '“每个交易日收盘后总结我持仓的走势与新闻”',
  },
]

export function MandateReadEmpty({ goChat }: { goChat: () => void }) {
  return (
    <section className={`${panel.panel} ${css.empty}`}>
      <div className={css.emptyHead}>
        <h2>还没有持续跟进的委托</h2>
        <p>在对话里说出关注对象和提醒条件，确认后火火会在后台按约定持续跟进并适时提醒你。</p>
      </div>
      <div className={css.examples} aria-label="常见委托示例">
        {examples.map((item) => (
          <div key={item.title} className={css.example}>
            <strong>{item.title}</strong>
            <span>{item.sample}</span>
          </div>
        ))}
      </div>
      <div className={css.emptyActions}>
        <button type="button" className={css.primary} onClick={goChat}>
          和火火聊聊
        </button>
      </div>
    </section>
  )
}
