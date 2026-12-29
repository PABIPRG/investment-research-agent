export const RAYS = ['DiscoveryRay0', 'DiscoveryRay1', 'DiscoveryRay2']
export const EYES = ['EyeLeft', 'EyeRight']
export const NODES = [
  'CompanionRoot',
  'SpiritBody',
  ...EYES,
  'HandLeft',
  'HandRight',
  'FolderControl',
  'PencilControl',
  'NibbleContact',
  'KnockRipple',
  'ConfusionQuestion',
  ...RAYS,
]
export const PROPS = new Set(NODES.slice(4))
export const FAMILIES = ['blink', 'big', 'thought', 'cautious', 'happy', 'playful']

/** Reads and writes complete local poses, so layers never accumulate on the mixer output. */
export function createRig(THREE, model) {
  const nodes = NODES.map((name) => model.getObjectByName(name) ?? new THREE.Object3D())
  const frame = () => {
    const entries = nodes.map((node) => ({
      p: node.position.clone(),
      q: node.quaternion.clone(),
      s: node.scale.clone(),
      m: node.morphTargetInfluences ? Float32Array.from(node.morphTargetInfluences) : null,
    }))
    return { entries, of: Object.fromEntries(NODES.map((name, i) => [name, entries[i]])) }
  }
  return {
    nodes,
    frame,
    read({ entries }) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i],
          e = entries[i]
        e.p.copy(node.position)
        e.q.copy(node.quaternion)
        e.s.copy(node.scale)
        if (e.m) for (let j = 0; j < e.m.length; j++) e.m[j] = node.morphTargetInfluences[j]
      }
    },
    write({ entries }) {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i],
          e = entries[i]
        node.position.copy(e.p)
        node.quaternion.copy(e.q)
        node.scale.copy(e.s)
        if (e.m) for (let j = 0; j < e.m.length; j++) node.morphTargetInfluences[j] = e.m[j]
      }
    },
    copy(source, target) {
      for (let i = 0; i < nodes.length; i++) {
        const a = source.entries[i],
          b = target.entries[i]
        b.p.copy(a.p)
        b.q.copy(a.q)
        b.s.copy(a.s)
        if (b.m) b.m.set(a.m)
      }
    },
  }
}

/** The largest authored scale of a node: its fully visible size. */
export function visibleScale(THREE, name, clips, preferred) {
  const result = new THREE.Vector3(1, 1, 1)
  const ordered = [clips.get(preferred), ...clips.values()].filter(Boolean)
  for (const clip of ordered) {
    const track = clip.tracks.find((item) => item.name === `${name}.scale`)
    if (!track) continue
    const stride = track.values.length / track.times.length
    const offset = stride === 9 ? 3 : 0
    let best = 0.05
    for (let i = offset; i < track.values.length; i += stride) {
      const total = track.values[i] + track.values[i + 1] + track.values[i + 2]
      if (total <= best) continue
      best = total
      result.fromArray(track.values, i)
    }
    if (best > 0.05) return result
  }
  return result
}

/** Find the authored moments where the pencil touches the page and where it touches the mouth. */
export function learnGrips(THREE, rig, mixer, clip, rest, full) {
  const probe = rig.frame(),
    write = rig.frame(),
    nibble = rig.frame()
  if (!clip) return { write, nibble }
  const action = mixer.clipAction(clip)
  const point = new THREE.Vector3(),
    turn = new THREE.Quaternion()
  const at = (time) => {
    action.time = time
    mixer.update(0)
    rig.read(probe)
  }
  action.play()
  at(Math.min(0.98, clip.duration))
  rig.copy(probe, write)
  at(Math.min(3.72, clip.duration))
  rig.copy(probe, nibble)
  let page = Infinity,
    mouth = Infinity
  const held = ['HandLeft', 'HandRight', 'FolderControl', 'PencilControl']
  for (let time = 0.3; time < clip.duration - 0.2; time += 0.1) {
    at(time)
    if (held.some((name) => probe.of[name].s.y < full[name].y * 0.9)) continue
    const folder = probe.of.FolderControl,
      pencil = probe.of.PencilControl
    point.copy(pencil.p).sub(folder.p).applyQuaternion(turn.copy(folder.q).invert())
    point.divide(folder.s)
    const miss =
      Math.abs(point.z - 0.05) +
      Math.max(0, Math.abs(point.x) - 0.2) +
      Math.max(0, Math.abs(point.y) - 0.3)
    if (miss < page) {
      page = miss
      rig.copy(probe, write)
    }
    for (let along = 0; along < 0.7; along += 0.2) {
      point.set(0, along, 0).multiply(pencil.s).applyQuaternion(pencil.q).add(pencil.p)
      const gap = point.distanceTo(probe.of.NibbleContact.p)
      if (gap >= mouth) continue
      mouth = gap
      rig.copy(probe, nibble)
    }
  }
  action.stop()
  rig.write(rest)
  return { write, nibble }
}

/** Keeps the silhouette inside the lens using a few extreme vertices per mesh. */
export function createSafeFrame(THREE, model, pose) {
  const SIDE = 1.93,
    TOP = 3.95,
    BOTTOM = -0.54
  const around = [],
    upright = []
  for (let x = -1; x <= 1; x++)
    for (let y = -1; y <= 1; y++)
      for (let z = -1; z <= 1; z++) if (x || y || z) around.push(new THREE.Vector3(x, y, z))
  // The body only leans a little, so it needs accuracy near the four screen edges.
  for (const s of [-1, 1])
    for (const [u, v] of [
      [0, 0],
      [0.22, 0],
      [-0.22, 0],
      [0, 0.22],
      [0, -0.22],
    ])
      upright.push(new THREE.Vector3(s, u, v), new THREE.Vector3(u, s, v))
  const parts = []
  model.traverse((mesh) => {
    if (!mesh.isMesh || mesh.name.startsWith('Eye')) return
    const position = mesh.geometry.attributes.position
    const morphs = mesh.geometry.morphAttributes.position ?? []
    const relative = mesh.geometry.morphTargetsRelative
    const directions = mesh.name === 'SpiritBody' ? upright : around
    const picked = new Set()
    for (const morph of [null, ...morphs]) {
      const best = directions.map(() => -Infinity),
        index = directions.map(() => 0)
      for (let i = 0; i < position.count; i++) {
        const base = !morph || relative
        const x = (base ? position.getX(i) : 0) + (morph ? morph.getX(i) : 0)
        const y = (base ? position.getY(i) : 0) + (morph ? morph.getY(i) : 0)
        const z = (base ? position.getZ(i) : 0) + (morph ? morph.getZ(i) : 0)
        for (let d = 0; d < directions.length; d++) {
          const reach = x * directions[d].x + y * directions[d].y + z * directions[d].z
          if (reach <= best[d]) continue
          best[d] = reach
          index[d] = i
        }
      }
      for (const i of index) picked.add(i)
    }
    parts.push({ mesh, vertices: [...picked] })
  })
  const origin = new THREE.Vector3(),
    point = new THREE.Vector3()
  return (mayShrink) => {
    // The user's turn happens above the pose. At a quarter turn, a hand
    // reaching towards the camera becomes the widest part of the silhouette.
    pose.updateWorldMatrix(true, true)
    let left = Infinity,
      right = -Infinity,
      bottom = Infinity,
      top = -Infinity
    for (const { mesh, vertices } of parts) {
      const e = mesh.matrixWorld.elements
      if (Math.hypot(e[0], e[1], e[2]) < 0.002) continue
      for (const vertex of vertices) {
        mesh.getVertexPosition(vertex, point).applyMatrix4(mesh.matrixWorld)
        left = Math.min(left, point.x)
        right = Math.max(right, point.x)
        bottom = Math.min(bottom, point.y)
        top = Math.max(top, point.y)
      }
    }
    if (left > right) return
    const { x, y } = origin.setFromMatrixPosition(pose.matrixWorld)
    const fit = mayShrink
      ? Math.min(1, (SIDE * 2) / (right - left), (TOP - BOTTOM) / (top - bottom))
      : 1
    if (fit < 1) {
      pose.scale.multiplyScalar(fit)
      left = x + (left - x) * fit
      right = x + (right - x) * fit
      bottom = y + (bottom - y) * fit
      top = y + (top - y) * fit
    }
    const dx = Math.max(0, -SIDE - left) - Math.max(0, right - SIDE)
    const dy = Math.max(0, BOTTOM - bottom) - Math.max(0, top - TOP)
    if (dx || dy) {
      origin.x += dx
      origin.y += dy
      if (pose.parent) pose.parent.worldToLocal(origin)
      pose.position.copy(origin)
    }
  }
}
