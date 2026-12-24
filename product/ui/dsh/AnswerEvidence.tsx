import { productFetch } from '../transport.js'
import { useContext, useEffect, useRef, useState } from 'react'
import { answerEvidencePath } from '../../source-evidence.js'
import type { DshUiContext } from '../dsh-face.js'
import type { EvidenceOrigin } from '../evidence-provenance.js'
import { evidenceNode, evidenceNodeKind } from './evidence-node.js'
import { IconPanelLeftOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { inlinePreviewWidth, PreviewContext } from './EvidencePane.js'
import { useText } from '../i18n/useText.js'
import { installCitationNavigation } from './citation-navigation.js'
import css from './AnswerEvidence.module.css'

export type EvidenceLink = {
  href: string
  label: string
  origin?: EvidenceOrigin
  provider?: string
  sourceAt?: string
}
export type EvidenceIndex = { cited: EvidenceLink[]; queried: EvidenceLink[] }
type Props = { sessionId: string; node: { data: { turn: number; seq: number; running: boolean } } }

function AnswerEvidence({ node, sessionId }: Props) {
  return <Index key={sessionId + ':' + node.data.turn} sessionId={sessionId} {...node.data} />
}

function CompletedEvidence({
  turn,
  sessionId,
  seq,
}: {
  turn: { turn: number }
  sessionId: string
  seq: number
}) {
  return (
    <Index
      key={sessionId + ':' + turn.turn}
      sessionId={sessionId}
      turn={turn.turn}
      seq={seq}
      running={false}
    />
  )
}

function Index({ sessionId, turn, seq, running }: Props['node']['data'] & { sessionId: string }) {
  const preview = useContext(PreviewContext)
  const t = useText()
  const [result, setResult] = useState<EvidenceIndex>()
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const root = useRef<HTMLElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ session: sessionId, seq: String(seq) })
    setError(false)
    productFetch(answerEvidencePath + '?' + params, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw Error('无法读取出处索引')
        return response.json() as Promise<EvidenceIndex>
      })
      .then((index) => {
        if (!controller.signal.aborted) setResult(index)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [sessionId, seq, retry])
  useEffect(() => {
    if (!root.current) return
    return installCitationNavigation(root.current, turn, running, (href, trigger) => {
      if (!preview || !result || window.innerWidth < inlinePreviewWidth) return
      const link = [...result.cited, ...result.queried].find((row) => row.href === href)
      if (link) preview.open({ href: link.href, label: link.label, trigger, focus: false })
    })
  }, [result, turn, running, preview])
  const retrying = retry > 0 && !result && !error
  const cited = result?.cited ?? []
  const queried = result?.queried ?? []
  if (!cited.length && !queried.length && !error && !retrying) return null
  const rows = (links: EvidenceLink[], offset = 0) => (
    <ol className={css.sources}>
      {links.map(({ href, label, origin, provider, sourceAt }, index) => {
        const meta = [
          provider,
          sourceAt,
          origin === 'external' ? '外部数据' : origin === 'internal' ? '内部记录' : undefined,
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <li
            key={href}
            tabIndex={-1}
            data-evidence-href={href}
            data-evidence-number={offset + index + 1}
          >
            <span className={css.number}>[{offset + index + 1}]</span>
            <a href={href} target="_blank" rel="noreferrer noopener">
              {label}
            </a>
            {meta && <span className={css.meta}>{meta}</span>}
            {preview && (
              <button
                type="button"
                className={css.inspect}
                aria-label={t('source.preview', { title: label })}
                title={t('source.preview', { title: label })}
                onClick={(event) =>
                  preview.open({ href, label, trigger: event.currentTarget, focus: true })
                }
              >
                <IconPanelLeftOutlineRegular size={15} />
              </button>
            )}
          </li>
        )
      })}
    </ol>
  )
  const total = cited.length + queried.length
  const previewLabels = (cited.length ? cited : queried)
    .slice(0, 2)
    .map((item) => item.label)
    .join('、')
  return (
    <section
      ref={root}
      className={css.index}
      data-huohuo-evidence={turn}
      aria-label={t('source.title')}
    >
      <details className={css.fold} open={retry > 0 || (error && !total) ? true : undefined}>
        <summary className={css.summary}>
          <strong>{t('source.title')}</strong>
          {total > 0 && <span className={css.count}>{total}</span>}
          {previewLabels && <span className={css.preview}>{previewLabels}</span>}
          {running && <span className={css.live}>更新中…</span>}
        </summary>
        <div className={css.body}>
          {retrying && <span role="status">{t('source.loading')}</span>}
          {!!cited.length && rows(cited)}
          {!!queried.length &&
            (cited.length ? (
              <details className={css.queries}>
                <summary>另查 {queried.length} 份未引用资料</summary>
                {rows(queried, cited.length)}
              </details>
            ) : (
              <>
                <p className={css.hint}>已查询，正文未直接引用：</p>
                {rows(queried)}
              </>
            ))}
          {error && (
            <div className={css.failure} role="status">
              出处暂未更新{result ? '，已加载的资料仍可查看。' : '。'}
              <button
                type="button"
                className={css.retry}
                onClick={() => setRetry((value) => value + 1)}
              >
                重试加载出处
              </button>
            </div>
          )}
        </div>
      </details>
    </section>
  )
}

export function installAnswerEvidence(ctx: DshUiContext) {
  ctx.effect(() => ctx.uiConversation.events.register(evidenceNode), '对话末尾出处投影')
  ctx.slots.inject('conversation.chat.node', () =>
    ctx.slots.register({ name: 'conversation.chat.node', key: evidenceNodeKind }, AnswerEvidence),
  )
  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register(
      { name: 'conversation.chat.turnTail', id: 'huohuo-answer-evidence', order: 10 },
      CompletedEvidence,
    ),
  )
}
