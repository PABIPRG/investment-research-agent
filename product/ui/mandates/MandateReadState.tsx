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

export function MandateReadEmpty({ goChat }: { goChat: () => void }) {
  return (
    <section className={`${panel.panel} ${css.empty}`}>
      <div>
        <h2>还没有持续跟进的委托</h2>
        <p>告诉火火你想持续关注什么。</p>
      </div>
      <button className={css.primary} onClick={goChat}>
        和火火聊聊
      </button>
    </section>
  )
}
