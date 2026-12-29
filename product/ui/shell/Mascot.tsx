import { useEffect, useRef, useState } from 'react'
import { companionMotion } from '../companion-state.js'
import css from './Companion.module.css'
// Reuse the rendered projection during remounts, rather than a differently framed illustration.
let modelPoster: string | undefined
export function Mascot({
  motion,
  arrival,
  visible = true,
  onState,
}: {
  motion: ReturnType<typeof companionMotion>
  arrival: boolean
  visible?: boolean
  onState?: (state: string) => void
}) {
  const requestedVisible = useRef(visible)
  requestedVisible.current = visible
  const requestedMotion = useRef(motion)
  requestedMotion.current = motion
  const canvas = useRef<HTMLCanvasElement>(null),
    player = useRef<{
      play: (name: string) => void
      turn: () => void
      setVisible: (visible: boolean) => void
      dispose: () => void
    }>(),
    lastTurn = useRef(-Infinity),
    introStarted = useRef(0),
    [ready, setReady] = useState(false),
    [failed, setFailed] = useState(false)
  useEffect(() => {
    return () => {
      player.current?.dispose()
      player.current = undefined
    }
  }, [])
  useEffect(() => {
    player.current?.setVisible(visible)
    if (!visible || player.current || failed) return
    // Let the shell paint and the user choose a panel before loading Three.
    let cancelled = false
    let timer: number | undefined
    let idle: number | undefined
    const start = async () => {
      if (cancelled || document.hidden || player.current) return
      try {
        const url = new URL('api/huohuo/companion/player.js', document.baseURI).href
        const module = await import(/* @vite-ignore */ url)
        if (cancelled || document.hidden || !requestedVisible.current || player.current) return
        player.current = module.mount(
          canvas.current,
          requestedMotion.current,
          (poster?: string) => {
            if (poster) modelPoster = poster
            setReady(true)
          },
          () => {
            setFailed(true)
            setReady(false)
          },
        )
        document.removeEventListener('visibilitychange', schedule)
      } catch {
        if (!cancelled) setFailed(true)
      }
    }
    const clear = () => {
      window.clearTimeout(timer)
      if (idle !== undefined) window.cancelIdleCallback(idle)
    }
    function schedule() {
      clear()
      if (document.hidden || player.current) return
      timer = window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function') {
          idle = window.requestIdleCallback(start, { timeout: 1200 })
        } else void start()
      }, 1500)
    }
    document.addEventListener('visibilitychange', schedule)
    schedule()
    return () => {
      cancelled = true
      clear()
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [visible, failed])
  useEffect(() => {
    player.current?.play(motion)
  }, [motion])
  useEffect(() => {
    onState?.(ready ? 'ready' : failed ? 'failed' : 'loading')
  }, [ready, failed, onState])
  const turn = () => {
    const now = performance.now()
    if (now - lastTurn.current < 750 || !player.current) return
    lastTurn.current = now
    player.current.turn()
  }
  useEffect(() => {
    if (arrival) introStarted.current = performance.now()
  }, [arrival])
  useEffect(() => {
    if (!arrival || !ready) return
    const timer = window.setTimeout(
      turn,
      Math.max(0, 1610 - (performance.now() - introStarted.current)),
    )
    return () => window.clearTimeout(timer)
  }, [arrival, ready])
  useEffect(() => {
    const root = canvas.current?.closest('[data-huohuo-global-companion]')
    root?.addEventListener('huohuo-companion-travel', turn)
    return () => root?.removeEventListener('huohuo-companion-travel', turn)
  }, [])
  return (
    <div
      className={css.mascot}
      data-motion={motion}
      data-companion-model={ready ? 'ready' : failed ? 'failed' : 'loading'}
      role="img"
      aria-label={`火火 · ${{ sigh: '轻叹后继续陪你', idle: '在这里', listening: '聆听', thinking: '思考中', working: '查阅与整理资料', speaking: '回应中', awaiting_reply: '等待你的回答', gentle_knock: '轻敲窗户', cautious: '请核对持仓风险', discovery: '发现重点线索', finance: '核对财务数据', filings: '查阅公告', comparison: '对照公司资料' }[motion]}`}
    >
      <canvas ref={canvas} data-model-visible={ready && !failed} />
      <img
        data-model-poster
        data-model-visible={!ready || failed}
        src={modelPoster || 'api/huohuo/companion/idle-poster.png'}
        alt=""
      />
    </div>
  )
}
