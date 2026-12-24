/** Center welcome + composer in tall windows while clearing the account summary. */
export function arrivalOffset({
  bodyHeight,
  arrivalHeight,
  composerHeight,
  quickHeight = 0,
  accountBottom,
}: {
  bodyHeight: number
  arrivalHeight: number
  composerHeight: number
  quickHeight?: number
  accountBottom: number
}) {
  return Math.max(
    accountBottom + 24,
    (bodyHeight - arrivalHeight - composerHeight - quickHeight) / 2,
  )
}
