export type DraftNumber = number | ''

/** 空白是正在编辑的状态。保留合法的 0，必填和范围交给原生表单校验。 */
export function draftNumber(input: HTMLInputElement): DraftNumber {
  return Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : ''
}
