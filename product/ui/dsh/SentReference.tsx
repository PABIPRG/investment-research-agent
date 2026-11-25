import { parseMentions } from '../../mandate-reference.js'
import type { DshUiContext } from '../dsh-face.js'
import css from '../references/References.module.css'
export function installSentReferences(ctx: DshUiContext) {
  ctx.effect(
    () =>
      ctx.uiConversation.userText.register({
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
}
