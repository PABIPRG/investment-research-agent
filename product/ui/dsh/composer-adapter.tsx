import type { ComponentType } from 'react'
import type { DshUiContext } from '../dsh-face.js'
import type { ComposerMenuProps, MandateOption, SelectionSpan } from '../references/types.js'
import { ComposerMenu } from '../references/ComposerMenu.js'
import { sourceName } from '../references/context.js'
import { installMandateSource } from './mandate-source.js'
import { installSelectionSource } from './selection-source.js'
import { installSentReferences } from './SentReference.js'
import { openNativeFiles } from './native-composer.js'
import './ComposerCompatibility.module.css'

export function installComposerAdapter(ctx: DshUiContext, agentPreset = 'huohuo') {
  installMandateSource(ctx, agentPreset)
  installSelectionSource(ctx, agentPreset)
  installSentReferences(ctx)
  type Injected = Omit<ComposerMenuProps, 'useInput' | 'inputActions'>
  ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register<Injected>(
      {
        name: 'conversation.input.left',
        id: 'huohuo-input-menu',
        order: -100,
        inject: (sessionId: string): Injected => ({
          sessionId,
          viewMandates: () => ctx.layout.selectPanel('huohuo-research'),
          focusInput: () => {
            const binding = ctx.sessions.binding(sessionId)
            if (binding) ctx.conversation.input.for(binding.ctx).focus()
          },
          openFiles: openNativeFiles,
          insertReference: (option: MandateOption, selection: SelectionSpan) => {
            const binding = ctx.sessions.binding(sessionId)
            return binding
              ? ctx.conversation.input.for(binding.ctx).insertReference(
                  {
                    source: option.source ?? sourceName,
                    ref: option.reference,
                    label: option.label,
                    clipboardText: option.reference,
                    appearance: 'file',
                  },
                  selection,
                )
              : false
          },
        }),
        // DSH's standard provide channel supplies useInput/inputActions at this slot.
      },
      ComposerMenu as ComponentType<Injected>,
    ),
  )
}
