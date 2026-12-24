/** Product UI contracts. DSH types and serialization live in the adapter. */
export interface SelectionSpan {
  start: number
  end: number
  draftRev: number
}
export interface MandateOption {
  kind: 'reference'
  label: string
  description?: string
  reference: string
  section?: string
  source?: string
}
export interface MandateAction {
  kind: 'action'
  action: 'mandates' | 'clear' | 'retry'
  label: string
  message: string
}
export type MandateCandidate = MandateOption | MandateAction
export interface ComposerInput {
  draft: string
  phase?: string
  draftRev?: number
  occurrences?: readonly { ref: string; offset?: number; length?: number }[]
}
export interface ComposerMenuProps {
  sessionId: string
  useInput: <T>(select: (input: ComposerInput | undefined) => T) => T
  inputActions: { captureInsertion?(): SelectionSpan }
  focusInput: () => void
  viewMandates: () => void
  openFiles: (anchor: HTMLElement) => boolean
  insertReference: (option: MandateOption, selection: SelectionSpan) => boolean
}
