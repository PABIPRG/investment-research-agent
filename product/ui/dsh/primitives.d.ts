/** Browser-only rc2 exports shared by the DSH module loader.
 * The npm release omits its private types. Declare only the host controls
 * and icons used by the product. */
declare module '@deepseek-ai/dsh-client-ui-primitives' {
  import type { ButtonHTMLAttributes, ComponentType, ReactElement, ReactNode } from 'react'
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
  export const Button: ComponentType<
    ButtonHTMLAttributes<HTMLButtonElement> & {
      variant?: 'ghost' | 'outline' | 'primary'
      size?: 'sm' | 'md'
    }
  >
  export const Tag: ComponentType<{
    tone?: 'outline' | 'neutral' | 'quiet' | 'warning' | 'danger' | 'success' | 'info'
    className?: string
    children: ReactNode
  }>
  export function SegmentedControl<T extends string>(props: {
    id: string
    label: string
    value: T
    options: readonly { value: T; label: string; disabled?: boolean }[]
    onChange(value: T): void
    disabled?: boolean
  }): ReactElement
  export const Switch: ComponentType<{
    checked: boolean
    onChange(value: boolean): void
    label: string
    disabled?: boolean
  }>
  type OutlineIcon = ComponentType<{ className?: string; size?: number }>
  export const IconChevronDownOutlineRegular: OutlineIcon
  export const IconChevronRightOutlineRegular: OutlineIcon
  export const IconPanelLeftOutlineRegular: OutlineIcon
  export const IconNewChatOutlineRegular: OutlineIcon
  export const IconChecklistOutlineRegular: OutlineIcon
  export const IconClockOutlineRegular: OutlineIcon
  export const IconEditOutlineRegular: OutlineIcon
  export const IconGaugeOutlineRegular: OutlineIcon
  export const IconFlatListOutlineRegular: OutlineIcon
  export const IconAlarmClockOutlineRegular: OutlineIcon
  export const IconDataOutlineRegular: OutlineIcon
  export const IconSearchOutlineRegular: OutlineIcon
  export const IconCloseOutlineRegular: OutlineIcon
  export const IconRightUpOutlineRegular: OutlineIcon
}
