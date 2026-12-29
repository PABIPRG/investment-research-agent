import { conversation } from './conversation-tracks.js'
import { research } from './research-tracks.js'
import { reminders } from './reminder-tracks.js'

// The authored clip still supplies the clock and the grip. The scores below supply the acting.
const variants = {
  thinking: [
    ['ponder', 'thinking', 0.34, 0.85],
    ['review', 'thinking_notes', 5.42, 0.78],
    ['nibble', 'thinking_notes', 3.72, 0.92],
  ],
  working: [
    ['write', 'thinking_notes', 0.84, 1.06],
    ['check', 'thinking_notes', 5.62, 0.84],
    ['pause', 'thinking', 1.72, 1.02],
  ],
  finance: [
    ['sum', 'thinking_notes', 0.98, 1.09],
    ['verify', 'thinking_notes', 5.26, 0.85],
  ],
  filings: [
    ['look-up', 'listening', 0.28, 0.88],
    ['scan', 'thinking_notes', 2.25, 0.92],
  ],
  comparison: [
    ['left-first', 'thinking', 0.88, 0.82],
    ['right-first', 'thinking_notes', 1.58, 0.88],
  ],
}

export const TAU = Math.PI * 2
export const mix = (a, b, k) => a + (b - a) * k
export const clamp = (v, low, high) => Math.max(low, Math.min(high, v))

export function ease(start, end, t) {
  const f = clamp((t - start) / (end - start), 0, 1)
  return f * f * (3 - 2 * f)
}

// Every channel a score may animate, with its resting value.
// Positions are in CompanionRoot space: +x is screen right, +z faces the viewer.
export const REST = {
  // Whole figure. Positive pitch nods down; positive roll tips the flame to screen left.
  pitch: 0,
  yaw: 0,
  roll: 0,
  lift: 0,
  x: 0,
  squash: 0,
  // Gaze (radians around the body centre) and eye shapes (0..1).
  gx: 0,
  gy: 0,
  blink: 0,
  big: 0,
  thought: 0,
  cautious: 0,
  happy: 0,
  playful: 0,
  // Flame.
  stretch: 0.1,
  hair: 0,
  buzz: 0,
  // Folder, relative to the authored grip.
  fx: 0,
  fy: 0,
  fz: 0,
  fpitch: 0,
  fyaw: 0,
  froll: 0,
  // Pencil tip on the paper, in folder space, and its height above the page.
  wx: 0,
  wy: 0.08,
  wl: 0,
  scrib: 0,
  // Pencil at the mouth, or held in the air. ax points away from the body.
  nib: 0,
  bite: 0,
  air: 0,
  ax: 0.95,
  ay: 0.15,
  az: 1.1,
  pa: 0,
  spin: 0,
  toss: 0,
  // Free hands, used by scores without props.
  lx: -0.95,
  ly: -0.25,
  lz: 0.85,
  lr: 0,
  lsz: 1,
  lc: 0,
  lvis: 1,
  rx: 0.95,
  ry: -0.25,
  rz: 0.85,
  rr: 0,
  rsz: 1,
  rvis: 1,
  ripple: 0,
  rays: 0,
}
const channels = Object.keys(REST)
const sideways = ['yaw', 'roll', 'gx', 'x', 'hair']

// Tracks are flat [time, value, ...] lists. The last value holds until the loop restarts,
// so it must match the first one. Equal neighbours are deliberate pauses.
export const scores = { ...conversation, ...research, ...reminders }

export function studyKeys(name) {
  return Object.hasOwn(variants, name) ? variants[name].map(([key]) => key) : []
}

export function motionDuration(key) {
  return scores[key].length * 1000
}

export function createStudySelector(random = Math.random) {
  const previous = new Map()
  const openings = new Map()
  const entered = new Set()
  let current, selection
  return (name, requested = '') => {
    if (name === current && (!requested || requested === selection?.key)) return selection
    current = name
    selection = undefined
    if (name === 'idle' || name === 'listening' || name === 'awaiting_reply') entered.clear()
    if (!Object.hasOwn(variants, name)) return
    // A turn may contain several thinking phases separated by calls. Avoid both
    // the last pose and the previous turn's opener when there is a third choice.
    const first = !entered.has(name)
    let options = variants[name].filter(([key]) => key !== previous.get(name))
    if (first && options.length > 1) options = options.filter(([key]) => key !== openings.get(name))
    // Only the interactive preview requests a specific take from the existing set.
    const explicit = requested && variants[name].find(([key]) => key === requested)
    const [key, clip, offset, speed] = explicit || options[Math.floor(random() * options.length)]
    previous.set(name, key)
    if (first) {
      openings.set(name, key)
      entered.add(name)
    }
    selection = { name, key, clip, offset, speed }
    return selection
  }
}

function sample(track, t) {
  let i = 2
  while (i < track.length && t > track[i]) i += 2
  if (i >= track.length) return track[track.length - 1]
  return mix(track[i - 1], track[i + 1], ease(track[i - 2], track[i], t))
}

function swap(a, left, right, sign) {
  const value = a[left]
  a[left] = a[right] * sign
  a[right] = value * sign
}

/** Fill `a` with every channel of a score at time t. No allocation in the frame loop. */
export function perform(score, t, a) {
  const cycle = score.once ? 0 : Math.floor(t / score.length)
  const local = score.once ? Math.min(t, score.length) : t - cycle * score.length
  for (const name of channels) a[name] = score[name] ? sample(score[name], local) : REST[name]
  if (score.arcs)
    for (const [name, start, duration, height] of score.arcs) {
      // Ballistic, unlike an eased track: fast off the ground, slow at the top.
      const u = (local - start) / duration
      if (u > 0 && u < 1) a[name] += 4 * height * u * (1 - u)
    }
  if (score.mirror || (score.flip && cycle % 2 === 1)) for (const name of sideways) a[name] *= -1
  if (score.mirror) {
    swap(a, 'lx', 'rx', -1)
    swap(a, 'ly', 'ry', 1)
    swap(a, 'lz', 'rz', 1)
    swap(a, 'lr', 'rr', -1)
  }
  return a
}

export function studyPose(variant, t) {
  const { pitch, yaw, roll, lift } = perform(scores[variant.key], t, {})
  return { pitch, yaw, roll, lift }
}

// A single reaction at the beginning of a phase. Never pulse on every loop of a clip.
export function expressionScale(name, t) {
  const beat = (start, peak, end) => ease(start, peak, t) * (1 - ease(peak, end, t))
  switch (name) {
    case 'listening':
      return 1 + 0.055 * beat(0, 0.32, 1.15)
    case 'thinking':
      return 1 - 0.045 * beat(0, 0.24, 0.66) + 0.07 * beat(0.28, 0.85, 1.96)
    case 'working':
      return 1 + 0.06 * beat(0, 0.39, 1.3)
    case 'finance':
      return 1 - 0.055 * beat(0, 0.22, 0.56) + 0.095 * beat(0.24, 0.78, 1.86)
    case 'filings':
      return 1 + 0.11 * beat(0, 0.38, 1.56)
    case 'comparison':
      return 1 + 0.08 * beat(0, 0.5, 1.42) + 0.08 * beat(1.42, 2, 2.94)
    case 'gentle_knock':
      return 1 + 0.055 * beat(0.3, 0.76, 1.5)
    case 'discovery':
      return 1 - 0.06 * beat(0, 0.26, 0.44) + 0.135 * beat(0.36, 0.6, 1.9)
    case 'cautious':
      return 1 - 0.07 * beat(0, 0.11, 0.24) + 0.19 * ease(0.12, 0.32, t) * (1 - ease(1.65, 2.35, t))
    default:
      return 1
  }
}

// Rotate around the centre of the whole rig, including every prop.
export function studyRig(THREE, model) {
  const pose = new THREE.Group()
  pose.position.y = 1.5
  model.position.y -= 1.5
  pose.add(model)
  return pose
}
