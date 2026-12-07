/** Browser-only rc2 exports shared by the DSH module loader.
 * The npm release omits the private type package; keep this face to the
 * existing Menu call contract used by the native Language settings row. */
declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { ComponentType, ReactNode } from 'react'
  export const Menu: ComponentType<{
    open: boolean
    onClose(): void
    items: { id: string; label: string }[]
    selectedId: string
    onSelect(id: string): void
    align: 'start' | 'end'
    portal: boolean
    anchor: ReactNode
  }>
  export const IconChevronDownOutlineRegular: ComponentType<{ className?: string }>
}
