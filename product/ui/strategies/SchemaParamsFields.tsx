import { Select } from '../shared/Select.js'
import {
  validateSchemaCrossConstraints,
  validateSchemaField,
  type ParamValue,
  type ParamsSchema,
} from './plugin-model.js'
import form from '../Form.module.css'

/** 纯 params_schema 驱动的参数渲染器；不耦合包内部是 DSL 还是其他实现。 */
export function SchemaParamsFields({
  schema,
  values,
  onChange,
  disabled,
}: {
  schema: ParamsSchema | null | undefined
  values: Record<string, ParamValue>
  onChange: (next: Record<string, ParamValue>) => void
  disabled?: boolean
}) {
  const crossErrors = validateSchemaCrossConstraints(schema, values)
  const set = (name: string, value: ParamValue) => onChange({ ...values, [name]: value })
  const numeric = (prop: { type?: string }) => prop.type === 'integer' || prop.type === 'number'
  return (
    <div className={form.grid}>
      {Object.entries(schema?.properties ?? {}).map(([name, prop]) => {
        const error = validateSchemaField(name, prop, values[name])
        const title = prop?.title || name
        const bounds = numeric(prop)
          ? [
              typeof prop.minimum === 'number' ? `最小 ${prop.minimum}` : null,
              typeof prop.maximum === 'number' ? `最大 ${prop.maximum}` : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : null
        const current = values[name]
        return (
          <label key={name}>
            {title}
            {prop?.type === 'boolean' ? (
              <input
                type="checkbox"
                checked={current === true}
                disabled={disabled}
                onChange={(event) => set(name, event.target.checked)}
              />
            ) : prop?.type === 'string' && prop.enum?.length ? (
              <Select
                value={String(current ?? '')}
                disabled={disabled}
                onChange={(event) =>
                  set(name, numeric(prop) ? Number(event.target.value) : event.target.value)
                }
              >
                {prop.enum.map((item) => (
                  <option key={String(item)} value={String(item)}>
                    {String(item)}
                  </option>
                ))}
              </Select>
            ) : (
              <input
                type={numeric(prop) ? 'number' : 'text'}
                min={numeric(prop) ? prop.minimum : undefined}
                max={numeric(prop) ? prop.maximum : undefined}
                step={prop?.type === 'integer' ? 1 : prop?.type === 'number' ? 'any' : undefined}
                required
                value={current === undefined || current === null ? '' : String(current)}
                disabled={disabled}
                onChange={(event) =>
                  set(name, numeric(prop) ? Number(event.target.value) : event.target.value)
                }
              />
            )}
            {bounds && <small>{bounds}</small>}
            {error && (
              <small role="alert" className={form.error}>
                {error}
              </small>
            )}
          </label>
        )
      })}
      {crossErrors.map((message) => (
        <p key={message} role="alert" className={form.error}>
          {message}
        </p>
      ))}
    </div>
  )
}
