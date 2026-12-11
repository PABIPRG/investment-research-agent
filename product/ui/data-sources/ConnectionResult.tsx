import { healthLabels, type ConnectionTestResult } from './model.js'
import css from './DataPlane.module.css'

export type TestState = { loading: boolean; result?: ConnectionTestResult; error?: string }

export function ConnectionResult({ test }: { test?: TestState }) {
  return (
    <>
      {test && !test.loading && (
        <p className={css.testResult} role="status">
          {test.error
            ? `测试失败：${test.error}`
            : `测试结果：${
                test.result?.status
                  ? (healthLabels[test.result.status] ?? test.result.status)
                  : '未知'
              }${
                typeof test.result?.latency_ms === 'number'
                  ? ` · 耗时 ${test.result.latency_ms} ms`
                  : ''
              }${test.result?.message ? ` · ${test.result.message}` : ''}${
                test.result?.error_code ? ` · ${test.result.error_code}` : ''
              }`}
        </p>
      )}
    </>
  )
}
