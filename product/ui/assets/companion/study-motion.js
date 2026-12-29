import { configureAction } from './knock-motion.js'
import {
  createStudySelector,
  REST,
  clamp,
  ease,
  mix,
  scores,
  perform,
  expressionScale,
} from './motion-sampling.js'
import { NODES, PROPS, createRig, visibleScale, learnGrips, createSafeFrame } from './motion-rig.js'
import { createPoseLayers } from './motion-pose.js'
export { createStudySelector, studyPose, expressionScale, studyRig } from './motion-sampling.js'

/** Plays a score over the authored clip. Every change of state starts from the visible pose. */
export function createMotionPlayer(
  THREE,
  model,
  pose,
  animations,
  attributes,
  random = Math.random,
) {
  const mixer = new THREE.AnimationMixer(model)
  const clips = new Map(animations.map((c) => [c.name, c]))
  const select = createStudySelector(random)
  const rig = createRig(THREE, model)
  const rest = rig.frame(),
    raw = rig.frame(),
    from = rig.frame(),
    goal = rig.frame()
  const full = {}
  for (const name of NODES) {
    const preferred =
      name === 'KnockRipple'
        ? 'gentle_knock'
        : name.startsWith('DiscoveryRay')
          ? 'discovery'
          : 'thinking_notes'
    full[name] = PROPS.has(name)
      ? visibleScale(THREE, name, clips, preferred)
      : rest.of[name].s.clone()
  }
  const { write, nibble } = learnGrips(THREE, rig, mixer, clips.get('thinking_notes'), rest, full)
  const keepInFrame = createSafeFrame(THREE, model, pose)

  const a = { ...REST }
  // x, y, pitch, yaw, roll, width, height
  const shown = [0, 1.5, 0, 0, 0, 1, 1]
  const before = [...shown]
  const wanted = [...shown]
  let active,
    motion,
    variant,
    score,
    elapsed = 0,
    fade = 0,
    hair = 0,
    hairSpeed = 0,
    tip = 0

  const { composeFace, composeFlame, composeProps, composeHands, blend } = createPoseLayers(
    THREE,
    rig,
    full,
    write,
    nibble,
    from,
    goal,
    a,
  )
  function play(name, reduced, requested = '') {
    const nextVariant = select(name, requested)
    const clipName = nextVariant?.clip ?? (name === 'sigh' ? 'cautious' : name)
    const clip = clips.get(clipName)
    if (!clip) return
    const next = mixer.clipAction(clip)
    const first = !active
    attributes.dataset.motion = name
    attributes.dataset.clip = clipName
    attributes.dataset.variant = nextVariant?.key ?? ''
    // Keep what is on screen, then give the mixer back a clean rig.
    rig.read(from)
    for (let i = 0; i < shown.length; i++) before[i] = shown[i]
    mixer.stopAllAction()
    rig.write(rest)
    motion = name
    active = next
    variant = nextVariant
    score = scores[variant?.key ?? name]
    elapsed = 0
    fade = first || reduced ? 0 : (score?.fade ?? 0.32)
    configureAction(next, name, attributes, THREE.LoopOnce, THREE.LoopRepeat)
      .reset()
      .setEffectiveWeight(1)
      .setEffectiveTimeScale(variant?.speed ?? 1)
      .play()
    next.time = variant?.offset ?? (reduced ? Math.min(clip.duration * 0.3, 1) : 0)
    mixer.update(0)
    rig.read(raw)
    if (reduced) tick(0, true)
    else if (first) tick(0)
    else rig.write(from)
  }

  function tick(dt, still = false) {
    if (!active) return
    elapsed += dt
    // The mixer skips values it believes are unchanged, so restore its own output first.
    rig.write(raw)
    mixer.update(dt)
    rig.read(raw)

    const t = still ? (score?.still ?? 0) : elapsed
    const k = still || !fade ? 1 : ease(0, fade, elapsed)
    const size = still ? 1 : expressionScale(motion, elapsed)
    if (score) {
      perform(score, t, a)
      const squash = still ? 0 : a.squash
      const breath = still || score.tense ? 0 : 0.012 * Math.sin(t * 2.6)
      // Lean from the base and squash towards the ground.
      wanted[0] = a.x - a.roll * 0.9
      wanted[1] = 1.5 * (1 + squash) + a.lift + breath + (size - 1) * 0.92
      wanted[2] = a.pitch
      wanted[3] = a.yaw
      wanted[4] = a.roll
      wanted[5] = size * (1 - squash * 0.5)
      wanted[6] = size * (1 + squash)
    } else {
      wanted[0] = wanted[2] = wanted[3] = wanted[4] = 0
      wanted[1] = 1.5 + (size - 1) * 0.92
      wanted[5] = wanted[6] = size
    }
    for (let i = 0; i < shown.length; i++)
      shown[i] = k >= 1 ? wanted[i] : mix(before[i], wanted[i], k)

    // The flame trails the head, overshoots and settles.
    const head = shown[0] - shown[4] * 1.7 + shown[3] * 0.4
    if (still) hair = hairSpeed = 0
    else if (dt > 0) {
      const drag = clamp((head - tip) / dt, -0.9, 0.9)
      hairSpeed += ((drag - hair) * 140 - hairSpeed * 9) * dt
      hair = clamp(hair + hairSpeed * dt, -1, 1)
    }
    tip = head

    if (score) {
      rig.copy(rest, goal)
      composeFace()
      composeFlame(t, still, hair)
      if (score.props) composeProps(t, hair)
      else composeHands()
    } else rig.copy(raw, goal)
    blend(k)

    pose.position.set(shown[0], shown[1], 0)
    pose.rotation.set(shown[2], shown[3], shown[4])
    pose.scale.set(shown[5], shown[6], shown[5])
    keepInFrame(!still)
  }

  function stop() {
    rig.write(raw)
    mixer.stopAllAction()
  }

  return { play, tick, stop }
}
