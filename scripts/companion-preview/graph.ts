import { sequence, notices, labels, type Scene } from './statechart'

const svgNS = 'http://www.w3.org/2000/svg'

/** Place nodes in tour order in the DOM and draw the return row right to left. */
export function drawChart(select: (scene: Scene) => void) {
  const study = document.getElementById('study')!
  const alerts = document.getElementById('alerts')!
  const nodes = new Map<Scene, HTMLButtonElement>()
  let active: Scene, last: Scene | undefined

  function button(parent: HTMLElement, key: Scene) {
    const el = document.createElement('button')
    el.textContent = labels[key]
    el.dataset.state = key
    el.addEventListener('click', () => select(key))
    parent.append(el)
    nodes.set(key, el)
    return el
  }
  sequence.forEach((scene, i) => {
    const el = button(study, scene)
    if (i >= 5) el.style.gridArea = '2 / ' + (10 - i)
  })
  const sigh = button(study, 'sigh')
  sigh.style.gridArea = '2 / 1'
  sigh.title = '任务失败时轻叹，然后回到待命'
  for (const key of notices) button(alerts, key)

  function draw(animate = false) {
    for (const [key, el] of nodes) el.setAttribute('aria-pressed', String(key === active))
    const flow = study.querySelector('svg')!
    const fork = alerts.querySelector('svg')!
    flow.replaceChildren()
    fork.replaceChildren()
    const at = (id: Scene) => {
      const e = nodes.get(id)!
      return {
        x: e.offsetLeft + e.offsetWidth / 2,
        y: e.offsetTop + e.offsetHeight / 2,
        l: e.offsetLeft,
        t: e.offsetTop,
        r: e.offsetLeft + e.offsetWidth,
        b: e.offsetTop + e.offsetHeight,
      }
    }
    const path = (svg: SVGSVGElement, d: string, selected: boolean) => {
      const line = document.createElementNS(svgNS, 'path')
      line.setAttribute('d', d)
      line.classList.toggle('selected', selected)
      if (selected && animate) {
        line.setAttribute('pathLength', '1')
        line.classList.add('flow-in')
      }
      svg.appendChild(line)
      return line
    }
    function link(from: Scene, to: Scene) {
      const a = at(from),
        b = at(to)
      const sign = Math.sign(b.x - a.x)
      const vertical = Math.abs(a.x - b.x) < 3
      const start = vertical ? a.b : sign > 0 ? a.r : a.l
      const end = vertical ? b.t - 3 : sign > 0 ? b.l - 2 : b.r + 2
      const wing = Math.min(4, Math.abs(end - start) * 0.38)
      const d = vertical
        ? 'M' + a.x + ' ' + start + ' V' + end + ' m-3 -4 3 4 3 -4'
        : 'M' +
          start +
          ' ' +
          a.y +
          ' H' +
          end +
          ' m' +
          -wing * sign +
          ' -3 ' +
          wing * sign +
          ' 3 ' +
          -wing * sign +
          ' 3'
      path(flow, d, to === active)
    }
    sequence.slice(1).forEach((scene, i) => link(sequence[i], scene))
    const fail = at('sigh'),
      start = at('idle'),
      end = at('awaiting_reply')
    const x = start.x + (start.r - start.x) * 0.5
    const back = path(
      flow,
      'M' +
        end.x +
        ' ' +
        end.t +
        ' v-5 Q' +
        end.x +
        ' ' +
        (end.t - 11) +
        ' ' +
        (end.x - 6) +
        ' ' +
        (end.t - 11) +
        ' H' +
        (x + 5) +
        ' q-5 0 -5 -5 V' +
        (start.b + 3) +
        ' m-3 4 3 -4 3 4',
      active === 'idle' && last === 'awaiting_reply',
    )
    if (!back.classList.contains('selected')) back.classList.add('return')
    path(
      flow,
      'M' + fail.x + ' ' + fail.t + ' V' + (start.b + 3) + ' m-3 4 3 -4 3 4',
      active === 'sigh' || (active === 'idle' && last === 'sigh'),
    )
    const centre = alerts.clientWidth / 2
    for (const key of [...notices].sort((a, b) => Number(a === active) - Number(b === active))) {
      const { x, t } = at(key)
      const dir = Math.sign(x - centre)
      path(
        fork,
        'M' +
          centre +
          ' 4 V10 H' +
          (x - dir * 5) +
          ' q' +
          dir * 5 +
          ' 0 ' +
          dir * 5 +
          ' 5 V' +
          (t - 3) +
          ' m-3 -4 3 4 3 -4',
        key === active,
      )
    }
    const dot = document.createElementNS(svgNS, 'circle')
    dot.setAttribute('cx', String(centre))
    dot.setAttribute('cy', '4')
    dot.setAttribute('r', '3.5')
    dot.classList.toggle(
      'selected',
      notices.some((n) => n === active),
    )
    fork.append(dot)
  }
  const observer = new ResizeObserver(() => draw())
  observer.observe(study)
  observer.observe(alerts)
  return (key: Scene) => {
    last = active
    active = key
    draw(true)
  }
}
