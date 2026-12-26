import { useEffect, useState } from 'react'
import notifyCss from './Editor.module.css'
import type { PushField } from './push-forms.js'

type SecretProps = {
  id: string
  value: string
  saved: boolean
  disabled?: boolean
  onChange: (next: string) => void
}

export function SecretInput({
  id,
  value,
  saved,
  disabled,
  placeholder,
  onChange,
}: SecretProps & { placeholder: string }) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!value) setVisible(false)
  }, [value])
  return (
    <div className={notifyCss.secretWrap}>
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        autoCorrect="off"
        maxLength={1001}
        disabled={disabled}
        value={value}
        placeholder={saved ? '已保存，留空保持不变' : placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className={notifyCss.secretToggle}
        disabled={disabled || !value}
        aria-label={visible ? '隐藏输入内容' : '显示输入内容'}
        onClick={() => setVisible((v) => !v)}
      >
        {visible ? '隐藏' : '显示'}
      </button>
    </div>
  )
}

export function SecretField({ field, ...input }: SecretProps & { field: PushField }) {
  return (
    <label htmlFor={input.id}>
      <span className={notifyCss.fieldHead}>
        <span className={notifyCss.fieldLabel}>
          {field.label}
          {field.optional && <span className={notifyCss.optionalTag}>选填</span>}
        </span>
        {input.saved && <span className={notifyCss.savedTag}>已保存</span>}
      </span>
      <SecretInput {...input} placeholder={field.placeholder} />
    </label>
  )
}
