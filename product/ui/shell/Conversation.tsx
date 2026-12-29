import { DirectoryNotice } from './DirectoryNotice.js'
import { useText } from '../i18n/useText.js'
import { request } from '../shared/api.js'
import { useSnapshot } from '../shared/useSnapshot.js'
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
import { PreviewContext } from '../dsh/EvidencePane.js'
import { Account } from './Account.js'
import { Arrival, QuickQuestions } from './Arrival.js'
import { arrivalItem } from './arrival-model.js'
import motionCss from './Companion.module.css'
import introCss from './Intro.module.css'
import css from './Conversation.module.css'
import questionsCss from './Questions.module.css'
import { isHistoryTransition } from './history-transition.js'
import { usePresentCompanion } from './companion-presentation.js'
import { studyLabel, useStudy } from './useStudy.js'
import type { Actions } from './types.js'
import { ViewTabs } from './ViewTabs.js'
import { useConversationFeedback } from './useConversationFeedback.js'
import { useCompanionDock } from './useCompanionDock.js'
import { useQuiet } from './useQuiet.js'
import { isConversationIntroSuppressed } from './welcome-transition.js'
import { conversationActivity } from './companion-feedback.js'
import { conversationFeedback } from './conversation-feedback.js'
import { useQuestionShortcut } from './useQuestionShortcut.js'
import { useInteractionEnd } from '../reminders/store.js'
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
  const sessionTitle = props.useSessions((s) =>
    props.sessionId ? s.byId[props.sessionId]?.title : undefined,
  )
  const sessionsReady = props.useSessions((s) => s.phase === 'ready')
  const needsWorkspace = workspaces.phase === 'ready' && workspaces.items.length === 0
  const entry = useSyncExternalStore(props.homeEntry.subscribe, props.homeEntry.getSnapshot)
  const t = useText()
  const [workspaceError, setWorkspaceError] = useState('')
  const [workspacePath, setWorkspacePath] = useState('')
  const { quiet } = useQuiet(),
    [view, setView] = useState<'chat' | 'trajectory'>('chat')
  const session = props.useSession((s) => s),
    status = props.useSessionStatus((s) => (props.sessionId ? s.get(props.sessionId) : undefined)),
    input = props.useInput((s) => s)
  useLayoutEffect(() => props.preview.close, [props.preview, props.sessionId, view])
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
  const { blank, phase } = conversationFeedback(session ?? { blank: !props.sessionId }, status)
  const pending = !!status?.pendingInteraction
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
  const arrival = !needsWorkspace && blank && view === 'chat'
  const summary = useSnapshot<{ items: MandateView[] }>(
    'arrival:' + props.sessionId,
    (signal) => request('mandate-summaries', undefined, signal),
    { paused: !arrival },
  )
  const current = arrival && !summary.error ? arrivalItem(summary.data?.items ?? [], t) : undefined
  const root = useRef<HTMLDivElement>(null)
  useEffect(
    () => (root.current ? props.mountComposer(root.current) : undefined),
    [props.mountComposer],
  )
  useQuestionShortcut(root, status?.pendingInteraction)
  useInteractionEnd(status?.pendingInteraction)
  useDeliverableProseGuard(root, props.sessionId)
  const { failed } = useConversationFeedback(
    root,
    props.sessionId,
    Boolean(input?.draft?.trim() || pending),
  )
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
    running: !!phase,
    streaming: phase === 'running' && activityPhase === 'speaking',
    working: activityPhase === 'working',
    failed,
    draft: input?.draft,
  })
  const visible = !needsWorkspace && !quiet && view === 'chat'
  const study = useStudy(props, root, visible && motion === 'working')
  usePresentCompanion({
    motion: study?.motion ?? motion,
    arrival: intro && blank && !isHistoryTransition(props.sessionId),
    visible,
  })
  return (
    <PreviewContext.Provider value={props.preview}>
      <View.Provider value={view}>
        <section
          ref={root}
          className={`${page.surface} ${css.conversation}`}
          data-huohuo-conversation
          data-huohuo-entry={entry}
          data-workspaces={workspaces.phase}
          data-huohuo-session={props.sessionId}
          data-view={view}
          data-arrival={arrival}
          data-intro={intro && blank && view === 'chat'}
          data-question={pending}
          data-history-loading={historyLoading}
          data-quiet={quiet}
          aria-label={t('chat.title')}
        >
          {!blank && (
            <header className={`${page.header} ${css.chatHead}`}>
              <div className={css.heading}>
                <h1 title={sessionTitle}>{sessionTitle || t('chat.title')}</h1>
                {hasTrajectory && <ViewTabs view={view} select={setView} />}
              </div>
              {phase && (
                <span className={css.muted} role="status" data-huohuo-progress={phase}>
                  {study ? studyLabel(study, t) : t(`chat.${phase}`)}
                </span>
              )}
            </header>
          )}
          {view === 'chat' && pending && <DirectoryNotice pending={status?.pendingInteraction} />}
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
                className={`${css.workspace} ${controls.controls}`}
                role="region"
                aria-label={t('chat.workspace')}
                onSubmit={(event) => {
                  event.preventDefault()
                  void props
                    .chooseWorkspace(workspacePath.trim())
                    .catch(() => setWorkspaceError(t('chat.folderError')))
                }}
              >
                <h1>{t('chat.workspace')}</h1>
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
                <button type="submit" data-variant="primary">
                  {t('chat.useFolder')}
                </button>
                {workspaceError && <p role="alert">{workspaceError}</p>}
              </form>
            )}
            {intro &&
              blank &&
              view === 'chat' &&
              !quiet &&
              !isHistoryTransition(props.sessionId) && (
                <>
                  <div className={introCss.iris} aria-hidden="true" />
                  <div className={introCss.message} data-huohuo-intro-message aria-hidden="true">
                    {t('chat.intro')}
                  </div>
                </>
              )}
            {arrival && <Account select={props.select} />}
            {!needsWorkspace && !quiet && view === 'chat' && (
              <div className={motionCss.dock} data-huohuo-companion aria-hidden="true" />
            )}
            {historyLoading && (
              <p className={css.historyLoading} role="status">
                {t('chat.opening')}
              </p>
            )}
            {arrival && (
              <Arrival
                select={props.select}
                current={current}
                error={!!summary.error}
                refresh={() => {
                  summary.invalidate()
                  summary.refresh()
                }}
              />
            )}
            {!needsWorkspace && (
              <div className={`${css.native} ${questionsCss.questions}`}>
                {props.renderFactorySlot(
                  'conversation.content',
                  { variant: 'embedded', phase: blank ? 'hero' : 'active', hero: false },
                  { slots: contentSlots },
                )}
              </div>
            )}
            {arrival && !current && (
              <QuickQuestions input={input} inputActions={props.inputActions} />
            )}
          </div>
        </section>
      </View.Provider>
    </PreviewContext.Provider>
  )
}
