import { NODES, EYES, FAMILIES, RAYS } from './motion-rig.js'
import { TAU, clamp, ease, mix } from './motion-sampling.js'

export function createPoseLayers(THREE, rig, full, write, nibble, from, goal, a) {
  const bodyMorphs = rig.nodes[1].morphTargetDictionary ?? {}
  const eyeMorphs = EYES.map((name) => {
    const dictionary = rig.nodes[NODES.indexOf(name)].morphTargetDictionary ?? {}
    return FAMILIES.map((family) =>
      [25, 50, 75, 100].map(
        (stage) => dictionary[family[0].toUpperCase() + family.slice(1) + stage],
      ),
    )
  })

  const v = new THREE.Vector3(),
    grip = new THREE.Vector3(),
    otherGrip = new THREE.Vector3(),
    start = new THREE.Vector3(),
    end = new THREE.Vector3(),
    zAxis = new THREE.Vector3(0, 0, 1),
    q = new THREE.Quaternion(),
    startTurn = new THREE.Quaternion(),
    endTurn = new THREE.Quaternion(),
    euler = new THREE.Euler()

  // Whichever hand is nearer the pencil in the authored pose keeps it.
  v.set(0, 0.3, 0)
    .multiply(full.PencilControl)
    .applyQuaternion(write.of.PencilControl.q)
    .add(write.of.PencilControl.p)
  const rightWrites = v.distanceTo(write.of.HandRight.p) <= v.distanceTo(write.of.HandLeft.p)
  const penHand = rightWrites ? 'HandRight' : 'HandLeft'
  const folderHand = rightWrites ? 'HandLeft' : 'HandRight'
  const outward = rightWrites ? 1 : -1

  function setStage(weights, stages, amount) {
    if (amount <= 0) return
    const u = Math.min(amount, 1) * 4
    const i = Math.min(3, Math.floor(u))
    if (i > 0 && stages[i - 1] !== undefined) weights[stages[i - 1]] += 1 - (u - i)
    if (stages[i] !== undefined) weights[stages[i]] += u - i
  }

  function composeFace() {
    // Eyes slide around the body centre, so they stay on the curved face.
    q.setFromEuler(euler.set(-a.gy, a.gx, 0))
    const others = a.big + a.thought + a.cautious + a.happy + a.playful
    const room = Math.max(0, 1 - a.blink)
    const share = others > room ? room / others : 1
    for (let i = 0; i < EYES.length; i++) {
      const eye = goal.of[EYES[i]]
      eye.p.applyQuaternion(q)
      // The authored eyeballs sit only .002 above the skin. Squashing the
      // flame broadens its cheeks enough to swallow them during a glance.
      eye.p.z += 0.014 + Math.abs(a.gx) * 0.1
      eye.q.premultiply(q)
      if (!eye.m) continue
      eye.m.fill(0)
      for (let f = 0; f < FAMILIES.length; f++) {
        // A fully closed lid drops below a pixel at the normal chat size.
        const amount = f ? a[FAMILIES[f]] * share : Math.min(a.blink, 0.86)
        setStage(eye.m, eyeMorphs[i][f], amount)
      }
    }
  }

  function composeFlame(t, still, hair) {
    const weights = goal.of.SpiritBody.m
    if (!weights) return
    const flicker = still ? 0 : 0.045 * Math.sin(t * 5.3) + 0.03 * Math.sin(t * 8.7 + 1)
    const sway = clamp(hair + a.hair + (still ? 0 : a.buzz * 0.2 * Math.sin(t * 38)), -1, 1)
    weights.fill(0)
    if (bodyMorphs.Body_Stretch !== undefined)
      weights[bodyMorphs.Body_Stretch] = clamp(a.stretch + flicker, -0.25, 1)
    if (bodyMorphs.HairLeft !== undefined) weights[bodyMorphs.HairLeft] = Math.max(0, sway)
    if (bodyMorphs.HairRight !== undefined) weights[bodyMorphs.HairRight] = Math.max(0, -sway)
  }

  function composeProps(t, hair) {
    const folder = goal.of.FolderControl,
      pencil = goal.of.PencilControl,
      holding = goal.of[folderHand],
      writing = goal.of[penHand],
      page = write.of.FolderControl
    q.setFromEuler(euler.set(a.fpitch, a.fyaw, a.froll + hair * 0.04))
    folder.p.copy(page.p)
    folder.p.x += a.fx
    folder.p.y += a.fy
    folder.p.z += a.fz
    folder.q.multiplyQuaternions(q, page.q)
    folder.s.copy(full.FolderControl)
    // The holding hand is rigid with the folder.
    holding.p.copy(write.of[folderHand].p).sub(page.p).applyQuaternion(q).add(folder.p)
    holding.q.multiplyQuaternions(q, write.of[folderHand].q)
    holding.s.copy(full[folderHand])

    // The writing hand follows the pencil tip across the sloped page.
    const x = a.wx + a.scrib * 0.02 * Math.sin(t * 31)
    const y = a.wy + a.scrib * 0.024 * Math.sin(t * 23)
    v.set(x, y, 0.057 + 0.07 * y + a.wl)
      .multiply(folder.s)
      .applyQuaternion(folder.q)
      .add(folder.p)
    grip.copy(write.of[penHand].p).sub(write.of.PencilControl.p)
    writing.p.copy(v).add(grip)
    writing.q.copy(write.of[penHand].q)
    pencil.q.copy(write.of.PencilControl.q)
    if (a.nib > 0) {
      otherGrip.copy(nibble.of[penHand].p).sub(nibble.of.PencilControl.p)
      grip.lerp(otherGrip, a.nib)
      writing.p.lerp(nibble.of[penHand].p, a.nib)
      writing.q.slerp(nibble.of[penHand].q, a.nib)
      pencil.q.slerp(nibble.of.PencilControl.q, a.nib)
      writing.p.y += a.bite * a.nib * 0.028 * Math.sin(t * 25)
      const contact = goal.of.NibbleContact
      contact.p.z += 0.012
      contact.s.copy(full.NibbleContact).multiplyScalar(a.nib)
    }
    if (a.air > 0) writing.p.lerp(v.set(a.ax * outward, a.ay, a.az), a.air)
    const angle = (a.spin * TAU + a.pa) * outward
    if (angle) {
      q.setFromAxisAngle(zAxis, angle)
      grip.applyQuaternion(q)
      pencil.q.premultiply(q)
    }
    writing.s.copy(full[penHand])
    pencil.p.copy(writing.p).sub(grip)
    pencil.p.y += a.toss
    // The pivot is at the lead. Leave it on the page while exposing the
    // back of the pencil beyond the mitten, including during the toss.
    pencil.s.copy(full.PencilControl)
    pencil.s.x *= 1.34
    pencil.s.z *= 1.34
    pencil.s.y *= 1.28 + 0.3 * Math.max(a.air, a.nib)
  }

  function composeHand(name, x, y, z, roll, size, contact, visible) {
    const hand = goal.of[name]
    hand.p.set(x, y, z)
    hand.q.premultiply(q.setFromAxisAngle(zAxis, roll))
    hand.s.copy(full[name]).multiplyScalar(Math.max(size * visible, 0.00001))
    hand.s.x *= 1 + contact * 0.2
    hand.s.y *= 1 - contact * 0.16
  }

  function composeHands() {
    composeHand('HandLeft', a.lx, a.ly, a.lz, a.lr, a.lsz, a.lc, a.lvis)
    composeHand('HandRight', a.rx, a.ry, a.rz, a.rr, a.rsz, 0, a.rvis)
    if (a.ripple > 0) {
      const ripple = goal.of.KnockRipple
      // The wave stays at the glass as the hand lifts away.
      ripple.p.set(-1.02, 0.1, 1.75)
      ripple.s.copy(full.KnockRipple).multiplyScalar(1.48 * a.ripple)
    }
    if (a.rays > 0)
      for (const name of RAYS) {
        const ray = goal.of[name]
        // Authored around a raised hand; carry the fan with this one.
        ray.p.x = a.lx + (ray.p.x + 0.78) * (0.9 + 0.25 * a.rays)
        ray.p.y = a.ly + (ray.p.y - 0.58) * (0.9 + 0.25 * a.rays)
        ray.s.copy(full[name]).multiplyScalar(Math.max(a.rays, 0.00001))
      }
  }

  function blend(k) {
    if (k >= 1) {
      rig.write(goal)
      return
    }
    const late = k ** 4
    for (let i = 0; i < NODES.length; i++) {
      const node = rig.nodes[i],
        old = from.entries[i],
        next = goal.entries[i],
        size = full[NODES[i]].y || 1
      // A hidden prop has no meaningful place. Grow it out of the body, or fold it back in,
      // instead of letting it fly across the figure.
      const was = ease(0, 0.25, old.s.y / size)
      const present = ease(0, 0.25, next.s.y / size)
      const will = present + (1 - present) * late
      start.copy(next.p).multiplyScalar(0.62).lerp(old.p, was)
      end.copy(old.p).multiplyScalar(0.62).lerp(next.p, will)
      node.position.lerpVectors(start, end, k)
      startTurn.copy(next.q).slerp(old.q, was)
      endTurn.copy(old.q).slerp(next.q, will)
      node.quaternion.slerpQuaternions(startTurn, endTurn, k)
      node.scale.lerpVectors(old.s, next.s, k)
      if (next.m)
        for (let j = 0; j < next.m.length; j++)
          node.morphTargetInfluences[j] = mix(old.m[j], next.m[j], k)
    }
  }

  return { composeFace, composeFlame, composeProps, composeHands, blend }
}
