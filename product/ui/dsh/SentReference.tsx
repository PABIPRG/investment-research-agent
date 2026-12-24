import { parseMentions } from '../../mandate-reference.js'
import { parseSelectionMentions } from '../../selection-reference.js'
import type { DshUiContext } from '../dsh-face.js'
import css from '../references/References.module.css'
import { previewSelection } from '../references/selection-context.js'
export function installSentReferences(ctx: DshUiContext) {
  // Older hosts display sent references as ordinary message text.
  const { userText } = ctx.uiConversation
  if (typeof userText?.register !== 'function') return
  ctx.effect(
    () =>
      userText.register({
        id: 'huohuo-mandate',
        order: 5,
        match: (text: string, from: number) => {
          const row = parseMentions(text.slice(from))[0]
          if (!row) return undefined
          const start = text.indexOf(row.mention, from)
          return {
            id: 'huohuo-mandate',
            start,
            end: start + row.mention.length,
            data: { label: row.label, target: row.target },
          }
        },
      }),
    '委托引用呈现',
  )
  ctx.effect(
    () =>
      userText.register({
        id: 'huohuo-selection',
        order: 6,
        match: (text: string, from: number) => {
          const row = parseSelectionMentions(text.slice(from))[0]
          if (!row) return undefined
          const start = text.indexOf(row.mention, from)
          return {
            id: 'huohuo-selection',
            start,
            end: start + row.mention.length,
            data: { label: row.label, target: row.target },
          }
        },
      }),
    '摘录引用呈现',
  )
  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      { name: 'conversation.user.text.node', key: 'huohuo-mandate', priority: 100 },
      ({ node, interactive }: any) => {
        const { label, target } = node.data
        if (!interactive) return <span className={css.reference}>@{label}</span>
        return (
          <button
            className={css.reference}
            title="查看引用的委托"
            onClick={() => {
              sessionStorage.setItem(
                'huohuo-return',
                JSON.stringify({ mandate: target.mandate, execution: target.execution }),
              )
              ctx.layout.selectPanel('huohuo-research')
            }}
          >
            @{label}
          </button>
        )
      },
    ),
  )
  ctx.slots.inject('conversation.user.text.node', () =>
    ctx.slots.register(
      { name: 'conversation.user.text.node', key: 'huohuo-selection', priority: 100 },
      ({ node, interactive }: any) => {
        const { label, target } = node.data
        if (!interactive) return <span className={css.reference}>{label}</span>
        return (
          <button
            type="button"
            className={css.reference}
            title="查看完整摘录内容"
            onClick={() => previewSelection(target)}
          >
            {label}
          </button>
        )
      },
    ),
  )
}
