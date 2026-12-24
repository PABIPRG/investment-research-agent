/** Test overlay only. Both chat and bounded research use deterministic fixtures. */
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { createDeliverablesAdapter } from './deliverables-model.js'
import { controlledResearchAdapter } from './single-plugin-model.js'

export const inject = ['llm', 'workspaceRegistry']

export function apply(ctx: Context) {
  const files = createDeliverablesAdapter(ctx.workspaceRegistry)
  const research = controlledResearchAdapter()
  class MatrixModel extends LlmAdapter {
    async listModels(provider: string) {
      return [await files.resolveModel(provider, 'controlled-host')]
    }
    resolveModel(provider: string, id: string) {
      return files.resolveModel(provider, id)
    }
    stream(options: GenerateOptions) {
      return options.tools?.length === 1 && options.tools[0].name === 'read_security_snapshot'
        ? research.stream(options)
        : files.stream(options)
    }
  }
  ctx.llm.registerAdapter(['single-plugin-fixture'], new MatrixModel())
}
