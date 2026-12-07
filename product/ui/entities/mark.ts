import { entityPresentation } from '../../entities/presentation.js'
import { entityIconMasks } from './icons.generated.js'

/** Pure rendering data shared by React and the native DSH adapter. */
export function entityTypeMarkData(code: string | undefined) {
  const display = entityPresentation(code)
  return { ...display, mask: entityIconMasks[display.icon] }
}
