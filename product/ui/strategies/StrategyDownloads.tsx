import { useId, useState } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './StrategyPlugins.module.css'

// 由两个客户端构建入口注入同一批文件，不读取实例或访问第三方下载站点。
declare const __HUOHUO_STRATEGY_DOWNLOADS__: {
  demos: { file: string; name: string; summary: string; level: string; base64: string }[]
  guide: string
  kit: string
}

function saveFile(file: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file
  document.body.appendChild(anchor)
  try {
    anchor.click()
  } finally {
    anchor.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

export function downloadStrategyZip(file: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  saveFile(file, new Blob([bytes], { type: 'application/zip' }))
}

export function StrategyDownloads({ busy, choose }: { busy: boolean; choose: () => void }) {
  const [panel, setPanel] = useState<'examples' | 'guide'>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const id = useId()
  const { demos, guide, kit } = __HUOHUO_STRATEGY_DOWNLOADS__
  function show(next?: typeof panel) {
    setError('')
    setNotice('')
    setPanel(next === panel ? undefined : next)
  }
  function download(file: string, zip?: string) {
    setError('')
    setNotice('')
    try {
      if (zip) downloadStrategyZip(file, zip)
      else saveFile(file, new Blob([guide], { type: 'text/markdown;charset=utf-8' }))
      setNotice(`已交给浏览器保存，文件名为 ${file}`)
    } catch {
      setError('无法开始下载，请重试或检查浏览器的下载设置。')
    }
  }
  return (
    <div className={css.resources}>
      <div className={css.toolbar}>
        <button
          type="button"
          data-variant="primary"
          disabled={busy}
          onClick={() => {
            show()
            choose()
          }}
        >
          导入策略包
        </button>
        <button
          type="button"
          aria-controls={id}
          aria-expanded={panel === 'examples'}
          onClick={() => show('examples')}
        >
          下载示例 <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-controls={id}
          aria-expanded={panel === 'guide'}
          onClick={() => show('guide')}
        >
          开发指南 <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
        </button>
      </div>
      <div id={id} hidden={!panel} className={css.downloads}>
        {panel === 'examples' && (
          <>
            <p className={css.meta}>下载后用「导入策略包」预览，确认后才会安装。</p>
            <ul className={css.examples}>
              {demos.map((demo) => (
                <li key={demo.file}>
                  <div>
                    <div className={css.exampleTitle}>
                      <strong>{demo.name}</strong>
                      <span>{demo.level}</span>
                    </div>
                    <p className={css.meta}>{demo.summary}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={`下载${demo.name}`}
                    onClick={() => download(demo.file, demo.base64)}
                  >
                    下载
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {panel === 'guide' && (
          <>
            <strong>制作自己的策略包</strong>
            <ol className={css.steps}>
              <li>解压开发资料包，复制 assets 里的 JSON 示例，或让编程 AI 先读 SKILL.md。</li>
              <li>改写包标识、参数和规则，用 Python 3.11+ 运行随附脚本，离线校验并打包。</li>
              <li>
                导入生成的 .hhstrat.zip。新增策略时保持固定篮子，在「验证规则」中选择已安装的包。
              </li>
            </ol>
            <div className={css.dialogActions}>
              <button type="button" onClick={() => download('huohuo-strategy-author.zip', kit)}>
                下载开发资料包
              </button>
              <button type="button" onClick={() => download('huohuo-strategy-guide.md')}>
                下载指南 (.md)
              </button>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className={css.error}>
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className={css.notice}>
            {notice}
          </p>
        )}
      </div>
    </div>
  )
}
