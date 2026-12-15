import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './Editor.module.css'

export function NotificationSwitch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled?: boolean
  onChange(value: boolean): void
}) {
  return (
    <label className={css.switchCard} data-disabled={disabled || undefined}>
      <span className={css.switchCopy}>
        <strong>{label}</strong>
        <span>{description}</span>
      </span>
      <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </label>
  )
}
