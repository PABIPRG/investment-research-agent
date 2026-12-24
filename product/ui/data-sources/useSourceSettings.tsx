import { useState, useEffect, useRef } from 'react'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import { DataPlaneError, fetchDataPlane, connectionCommand, type DataPlaneState } from './model.js'
import type { Action } from './SourceCoverage.js'
import css from './DataPlane.module.css'

/** Settings and the repair shortcut read the same revisions and use the
 * same guarded commands. Merely opening either never runs a sample. */
export function useSourceSettings(loaded?: (data: DataPlaneState) => void) {
  const [state, setState] = useState<DataPlaneState>()
  const [reading, setReading] = useState(true)
  const [readIssue, setReadIssue] = useState<ReadFailure>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const sequence = useRef(0)
  const refresh = async () => {
    const turn = ++sequence.current
    setReading(true)
    try {
      const data = await fetchDataPlane()
      if (sequence.current !== turn) return
      setState(data)
      setReadIssue(undefined)
      loaded?.(data)
      return data
    } catch (err) {
      if (sequence.current === turn) setReadIssue(readFailure(err))
    } finally {
      if (sequence.current === turn) setReading(false)
    }
  }
  useEffect(() => {
    void refresh()
    return () => {
      sequence.current++
    }
  }, [])
  const saved = async (notice: string) => {
    setError('')
    setMessage(notice)
    await refresh()
  }
  const execute = async (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const data = await connectionCommand(body)
      setState(data)
    } catch (err) {
      const latest = await refresh()
      return {
        message: err instanceof Error ? err.message : '操作未完成，请刷新核对',
        refreshedConflict: !!latest && err instanceof DataPlaneError && err.status === 409,
        unconfirmed: !(err instanceof DataPlaneError) || err.status >= 500,
        latest,
      }
    } finally {
      setBusy(false)
    }
  }

  const command: Action = async (body, notice) => {
    const failure = await execute(body)
    if (failure) setError(failure.message)
    else setMessage(notice)
  }
  const locked = reading || busy
  const feedback = (
    <>
      <ReadStatus loading={reading} hasData={!!state} label="正在加载数据源状态…" compact />
      <ReadFeedback
        error={readIssue?.title}
        failure={readIssue}
        subject="数据源状态"
        hasData={!!state}
        retry={() => void refresh()}
        retrying={locked}
      />
      {error && <p role="alert">{error}</p>}
      {message && (
        <p role="status" className={css.testResult}>
          {message}
        </p>
      )}
    </>
  )
  return { state, busy, locked, feedback, command, execute, saved, refresh }
}
