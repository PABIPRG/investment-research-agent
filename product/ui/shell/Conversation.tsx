import { useText } from '../i18n/useText.js'
import { productFetch } from '../transport.js'
import { primeDraftReferences } from '../references/context.js'
import { primeSelectionReferences } from '../references/selection-context.js'
import page from '../shared/Page.module.css'
import controls from '../shared/Controls.module.css'
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { companionMotion } from '../companion-state.js'
import type { ChatRuntime } from '../dsh-face.js'
import type { MandateView } from '../mandates/model.js'
import { Account } from './Account.js'
import { Arrival } from './Arrival.js'
import motionCss from './Companion.module.css'
import introCss from './Intro.module.css'
import css from './Conversation.module.css'
import questionsCss from './Questions.module.css'
import { History } from './History.js'
import { isHistoryTransition } from './history-transition.js'
import { presentCompanion } from './companion-presentation.js'
import type { Actions } from './types.js'
import { ViewTabs } from './ViewTabs.js'
import { useConversationFeedback } from './useConversationFeedback.js'
import { useCompanionDock } from './useCompanionDock.js'
import { useQuiet } from './useQuiet.js'
import { beginWelcomeTransition, isConversationIntroSuppressed } from './welcome-transition.js'
import { conversationActivity } from './companion-feedback.js'
import { useQuestionShortcut } from './useQuestionShortcut.js'
import { useDeliverableProseGuard } from '../deliverables/useDeliverableProseGuard.js'
const View = createContext<'chat' | 'trajectory'>('chat')
function NativeViews(props: ChatRuntime) {
  const view = useContext(View)
  return props.renderSlot('conversation.session', { view })
}
const contentSlots = { views: NativeViews }
let introPlayed = false
export function Conversation(props: ChatRuntime & Actions) {
  const workspaces = props.useWorkspaces((s) => s)
  const sessionsReady = props.useSessions((s) => s.phase === 'ready')
  const needsWorkspace = workspaces.phase === 'ready' && workspaces.items.length === 0
  const entry = useSyncExternalStore(props.homeEntry.subscribe, props.homeEntry.getSnapshot)
  const t = useText()
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspacePath, setWorkspacePath] = useState('')
  const { quiet } = useQuiet(),
    [history, setHistory] = useState(false),
    [view, setView] = useState<'chat' | 'trajectory'>('chat')
  const session = props.useSession((s) => s),
    status = props.useSessionStatus((s) => (props.sessionId ? s.get(props.sessionId) : undefined)),
    input = props.useInput((s) => s)
  const hasTrajectory = props.useTrajectory((s) =>
    Boolean(
      s.eventNodes.length ||
        s.requests.length ||
        s.partial ||
        s.runningCalls.length ||
        s.systemPrompts?.length,
    ),
  )
  useEffect(() => {
    if (input?.draft) {
      primeDraftReferences(input.draft)
      primeSelectionReferences(input.draft)
    }
  }, [input?.draft])
  const activityPhase = props.useTrajectory(conversationActivity)
  useEffect(() => {
    if (!hasTrajectory) setView('chat')
  }, [hasTrajectory, props.sessionId])
  const blank = session?.blank === true || (!session && !props.sessionId),
    pending = !!status?.pendingInteraction
  const historyLoading =
    isHistoryTransition(props.sessionId) && (!session || session.openState === 'loading')
  useEffect(() => {
    if (
      props.homeEntry.advance({
        ready: sessionsReady && workspaces.phase === 'ready',
        hasWorkspace: workspaces.items.length > 0,
        sessionId: props.sessionId,
        openState: session?.openState,
        blank,
      })
    )
      void props.home(props.sessionId).catch(props.homeEntry.fail)
  }, [
    entry,
    sessionsReady,
    workspaces.phase,
    workspaces.items.length,
    props.sessionId,
    session?.openState,
    blank,
  ])
  const [intro, setIntro] = useState(false)
  useLayoutEffect(() => {
    if (
      entry === 'ready' &&
      blank &&
      !introPlayed &&
      !quiet &&
      view === 'chat' &&
      !isHistoryTransition(props.sessionId)
    ) {
      introPlayed = true
      // Decide once at entry. A late model must never replay the entrance over a usable page.
      const modelReady = document.querySelector(
        '[data-huohuo-global-companion] [data-companion-model="ready"]',
      )
      if (
        props.sessionId &&
        session?.openState === 'open' &&
        modelReady &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches &&
        !isConversationIntroSuppressed() &&
        !input?.draft?.trim()
      ) {
        setIntro(true)
      }
    }
    if (!blank) setIntro(false)
  }, [entry, blank, quiet, view, props.sessionId, session?.openState, session?.blank, input?.draft])
  const [activity, setActivity] = useState<MandateView[]>([]),
    [loadError, setLoadError] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useEffect(
    () => (root.current ? props.mountComposer(root.current) : undefined),
    [props.mountComposer],
  )
  useQuestionShortcut(root, status?.pendingInteraction)
  useDeliverableProseGuard(root, props.sessionId)
  const { failed } = useConversationFeedback(
    root,
    props.sessionId,
    Boolean(input?.draft?.trim() || pending),
  )
  useEffect(() => {
    const abort = new AbortController()
    productFetch('api/huohuo/mandate-summaries', { signal: abort.signal, cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw Error()
        return r.json()
      })
      .then((data) => setActivity(data.items))
      .catch(() => {
        if (!abort.signal.aborted) setLoadError(true)
      })
    return () => abort.abort()
  }, [props.sessionId])
  useCompanionDock(root, {
    sessionId: props.sessionId,
    blank,
    pending,
    quiet,
    view,
    openState: session?.openState,
  })
  const motion = companionMotion({
    pending,
    running: status?.running,
    streaming: Boolean(status?.running && activityPhase === 'speaking'),
    working: activityPhase === 'working',
    failed,
    draft: input?.draft,
  })
  useLayoutEffect(() => {
    presentCompanion({
      motion,
      arrival: intro && blank && !isHistoryTransition(props.sessionId),
      visible: !quiet && view === 'chat',
    })
    return () => presentCompanion({ motion: 'idle', arrival: false, visible: false })
  }, [motion, intro, blank, quiet, view, props.sessionId])
  return (
    <View.Provider value={view}>
      <section
        ref={root}
        className={`${page.surface} ${css.conversation}`}
        data-huohuo-conversation
        data-huohuo-entry={entry}
        data-huohuo-session={props.sessionId}
        data-view={view}
        data-arrival={blank && view === 'chat'}
        data-intro={intro && blank && view === 'chat'}
        data-question={pending}
        data-history-loading={historyLoading}
        data-quiet={quiet}
        aria-label={t('chat.title')}
      >
        <header className={`${page.header} ${css.chatHead}`}>
          <div className={css.heading}>
            <h1 className={page.srOnly}>{t('chat.title')}</h1>
            {hasTrajectory && <ViewTabs view={view} select={setView} />}
          </div>
          {status?.running && (
            <span className={css.muted} role="status">
              {t('chat.running')}
            </span>
          )}
          <div className={css.chatActions}>
            <button
              type="button"
              data-variant="primary"
              onClick={() => {
                const dock = root.current?.querySelector<HTMLElement>('[data-huohuo-companion]')
                if (
                  !blank &&
                  !quiet &&
                  view === 'chat' &&
                  dock &&
                  getComputedStyle(dock).visibility !== 'hidden'
                )
                  beginWelcomeTransition(dock.getBoundingClientRect())
                props.start()
              }}
            >
              {t('chat.new')}
            </button>
            <button onClick={() => setHistory(true)}>{t('chat.history')}</button>
          </div>
        </header>
        <div className={css.chatBody} data-huohuo-chat-body>
          {entry === 'error' && (
            <div role="alert">
              {t('home.openFailed')}
              <button onClick={props.homeEntry.retry}>{t('common.retry')}</button>
              <button onClick={props.homeEntry.cancel}>{t('home.stay')}</button>
            </div>
          )}
          {needsWorkspace && (
            <form
              className={controls.controls}
              role="region"
              aria-label={t('chat.workspace')}
              onSubmit={(event) => {
                event.preventDefault()
                void props
                  .chooseWorkspace(workspacePath.trim())
                  .catch(() => setWorkspaceError(t('chat.folderError')))
              }}
            >
              <p>{t('chat.folderHint')}</p>
              <label>
                {t('chat.folder')}
                <input
                  value={workspacePath}
                  onChange={(event) => setWorkspacePath(event.target.value)}
                  placeholder={t('chat.folderPlaceholder')}
                  required
                />
              </label>
              <button type="submit">{t('chat.useFolder')}</button>
              {workspaceError && <p role="alert">{workspaceError}</p>}
            </form>
          )}
          {intro && blank && view === 'chat' && !quiet && !isHistoryTransition(props.sessionId) && (
            <>
              <div className={introCss.iris} aria-hidden="true" />
              <div className={introCss.message} data-huohuo-intro-message aria-hidden="true">
                {t('chat.intro')}
              </div>
            </>
          )}
          {blank && view === 'chat' && <Account select={props.select} />}
          {!quiet && view === 'chat' && (
            <div className={motionCss.dock} data-huohuo-companion aria-hidden="true" />
          )}
          {historyLoading && (
            <p className={css.historyLoading} role="status">
              {t('chat.opening')}
            </p>
          )}
          {blank && view === 'chat' && (
            <Arrival
              select={props.select}
              input={input}
              inputActions={props.inputActions}
              items={activity}
              error={loadError}
            />
          )}
          <div className={`${css.native} ${questionsCss.questions}`}>
            {props.renderFactorySlot(
              'conversation.content',
              { variant: 'embedded', phase: blank ? 'hero' : 'active', hero: false },
              { slots: contentSlots },
            )}
          </div>
        </div>
        {history && <History {...props} close={() => setHistory(false)} />}
      </section>
    </View.Provider>
  )
}
