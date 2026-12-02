import { SecurityPicker } from '../investment/SecurityPicker.js'
import type { Security } from '../investment/types.js'
import { PortfolioQuickPick } from './PortfolioQuickPick.js'
import css from './MultiSecurityPicker.module.css'

export function MultiSecurityPicker({
  value,
  onChange,
  maximum,
  disabled = false,
  stocksOnly = false,
}: {
  value: Security[]
  onChange: (value: Security[]) => void
  maximum: number
  disabled?: boolean
  stocksOnly?: boolean
}) {
  const add = (security?: Security) => {
    if (!security || value.some((item) => item.code === security.code) || value.length >= maximum)
      return
    onChange([...value, security])
  }
  const remove = (code: string) => onChange(value.filter((item) => item.code !== code))
  return (
    <div className={css.multiPicker} aria-label="证券篮子">
      <div className={css.pickerHead}>
        <strong>证券篮子</strong>
        <span>
          {value.length} / {maximum}
        </span>
      </div>
      {value.length > 0 && (
        <ul className={css.securityChips} aria-label="已选择证券">
          {value.map((security) => (
            <li key={security.code}>
              <span>
                <strong>{security.name}</strong> {security.code}
              </span>
              <button
                type="button"
                aria-label={`移除${security.name}`}
                disabled={disabled}
                onClick={() => remove(security.code)}
              >
                移除
              </button>
            </li>
          ))}
        </ul>
      )}
      <PortfolioQuickPick
        selected={value}
        maximum={maximum}
        disabled={disabled}
        stocksOnly={stocksOnly}
        onAdd={add}
        onRemove={remove}
      />
      {value.length < maximum && (
        <SecurityPicker
          key={`security-${value.length}-${value.map((item) => item.code).join('.')}`}
          value={undefined}
          onChange={add}
          disabled={disabled}
          stocksOnly={stocksOnly}
        />
      )}
      <p className={css.hint}>
        {stocksOnly
          ? '动态资产池仅支持沪深 A 股，最多 20 只。'
          : '固定篮子支持沪深 A 股和股票型 ETF，最多 3 只。'}
      </p>
    </div>
  )
}
