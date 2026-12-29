import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activeStudy } from '../product/ui/shell/study-call.js'
import { readFile } from 'node:fs/promises'
import { perform, REST, scores } from '../product/ui/assets/companion/motion-sampling.js'
import { createInteraction } from '../product/ui/assets/companion/interaction-motion.js'
import {
  createStudySelector,
  studyPose,
  expressionScale,
  studyRig,
  createMotionPlayer,
} from '../product/ui/assets/companion/study-motion.js'

const call = (name: string, args: unknown = { confirmation_id: 'X' }) => ({
  name,
  phase: 'start',
  callId: 'running',
  turn: 4,
  argsRaw: JSON.stringify(args),
})

test('only a dispatched, individually identifiable task can direct the companion', () => {
  const one = call('financials_lookup', { confirmation_id: 'id', periods: 3 })
  assert.equal(activeStudy([one])?.motion, 'finance')
  assert.equal(activeStudy([one])?.detail, 3)
  assert.equal(activeStudy([call('stock_valuation_lookup')])?.motion, 'finance')
  assert.equal(activeStudy([call('announcement_search')])?.motion, 'filings')
  assert.equal(activeStudy([call('announcement_document_lookup')])?.motion, 'filings')
  assert.equal(activeStudy([call('peer_group_builder')])?.motion, 'comparison')
  const batch = call('research_batch', {
    confirmation_ids: ['a', 'b'],
    queries: ['financials_lookup'],
  })
  assert.equal(activeStudy([batch])?.motion, 'comparison')
  assert.equal(activeStudy([batch])?.detail, 2)
  for (const list of [
    [one, call('announcement_search')],
    [{ ...one, phase: 'preparing' }],
    [{ ...one, argsRaw: '{' }],
    [call('announcement_search', {})],
    [call('financials_lookup', { confirmation_id: 1 })],
    [call('query_market', { keyword: '公告、财报、同业' })],
    [call('research_batch', { confirmation_ids: ['a', 'a'], queries: ['financials_lookup'] })],
    [call('research_batch', { confirmation_ids: ['a'], queries: ['financials_lookup'] })],
    [{ ...one, callId: '' }],
    [{ ...one, turn: 0 }],
    [
      call('research_batch', {
        confirmation_ids: ['a', 'b'],
        queries: ['quote_history', 'quote_history'],
      }),
    ],
    [null],
  ])
    assert.equal(activeStudy(list), undefined)
})

test('equivalent variations stay fixed in one phase and do not immediately repeat', () => {
  const select = createStudySelector(() => 0)
  for (const name of ['thinking', 'working', 'finance', 'filings', 'comparison']) {
    const first = select(name)
    assert.equal(select(name), first)
    select('speaking')
    const second = select(name)
    assert.ok(first && second)
    assert.notEqual(first.key, second.key)
  }
  for (const name of ['cautious', 'discovery', 'gentle_knock', 'sigh', 'awaiting_reply', 'idle'])
    assert.equal(select(name), undefined)
})
test('中途工具调用后的再次思考不覆盖本轮开场记忆', () => {
  for (const name of ['thinking', 'working']) {
    const select = createStudySelector(() => 0)
    let opening, last
    for (let i = 0; i < 6; i++) {
      select('idle')
      select('listening')
      const first = select(name)!.key
      assert.notEqual(first, opening)
      assert.notEqual(first, last)
      opening = first
      select('finance')
      last = select(name)!.key
      assert.notEqual(last, opening)
      select('speaking')
    }
  }
})
test('a comparison looks to both sides, a filing looks up, finance stays over the notes', () => {
  const select = createStudySelector(() => 0)
  const times = Array.from({ length: 100 }, (_, i) => i / 10)
  const poses = (name: string) => times.map((t) => studyPose(select(name), t))
  const yaw = poses('comparison').map((p) => p.yaw)
  assert.ok(Math.max(...yaw) > 0.16 && Math.min(...yaw) < -0.16)
  assert.ok(poses('filings').some((p) => p.pitch < -0.07))
  assert.ok(poses('finance').every((p) => p.pitch >= 0))
})

test('缩放只随阶段开场发生，风险更醒目，日常互动能收能放', () => {
  const motions = [
    'listening',
    'thinking',
    'working',
    'finance',
    'filings',
    'comparison',
    'gentle_knock',
    'discovery',
    'cautious',
  ]
  const peak = (name: string) =>
    Math.max(...Array.from({ length: 90 }, (_, i) => expressionScale(name, i / 30)))
  for (const name of motions) {
    assert.equal(expressionScale(name, 0), 1)
    assert.ok(peak(name) > 1.04)
    assert.equal(expressionScale(name, 3), 1)
    assert.equal(expressionScale(name, 8.6), 1)
  }
  assert.ok(expressionScale('finance', 0.22) < 1)
  assert.ok(peak('gentle_knock') < peak('discovery') && peak('discovery') < peak('cautious'))
  for (const name of ['idle', 'awaiting_reply', 'sigh', 'speaking']) assert.equal(peak(name), 1)
})

test('动作轨道按时间推进，循环衔接无跳变，单次提醒在结束后保持收势', () => {
  for (const [name, score] of Object.entries(scores)) {
    for (const [key, track] of Object.entries(score)) {
      if (!Array.isArray(track) || key === 'arcs') continue
      const id = name + ' ' + key
      assert.ok(Object.hasOwn(REST, key), id)
      assert.equal(track.length % 2, 0, id)
      assert.equal(track[0], 0, id)
      assert.ok(track.every(Number.isFinite), id)
      let previous = -1
      for (let i = 0; i < track.length; i += 2) {
        const time = track[i]
        assert.ok(typeof time === 'number' && time > previous && time <= score.length, id)
        previous = time
      }
    }
    const end = perform(score, score.length - 1e-6, {})
    const next = perform(score, score.length, {})
    for (const key of Object.keys(REST)) {
      const delta = end[key] - next[key]
      const change = key === 'spin' ? delta - Math.round(delta) : delta
      assert.ok(Math.abs(change) < 1e-5, name + ' ' + key)
    }
    if ('once' in score && score.once) {
      assert.deepEqual(perform(score, score.length * 2.5, {}), next)
    }
  }
})

async function loadStage() {
  const dir = new URL('../../product/ui/assets/companion/', import.meta.url)
  const THREE = await import(new URL('vendor/three.module.js', dir).href)
  const { GLTFLoader } = await import(new URL('vendor/GLTFLoader.js', dir).href)
  const { frameCompanion } = await import(new URL('renderer.js', dir).href)
  const bytes = await readFile(new URL('huohuo-animated.glb', dir))
  const { scene, animations } = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
  )
  const pose = studyRig(THREE, scene)
  const player = createMotionPlayer(THREE, scene, pose, animations, { dataset: {} }, () => 0)
  const camera = new THREE.OrthographicCamera()
  frameCompanion(camera, 240, 280)
  camera.updateMatrixWorld()
  return { THREE, pose, scene, player, camera }
}

test('转笔时笔离手又接回，查公告时双眼露出，机会与风险的手势可以区分', async () => {
  const { THREE, pose, scene, player, camera } = await loadStage()
  const node = (name: string) => scene.getObjectByName(name)
  const step = (seconds: number) => {
    const frames = Math.ceil(seconds * 30)
    for (let i = 0; i < frames; i++) player.tick(seconds / frames)
    pose.updateMatrixWorld(true)
  }
  const right = node('HandRight')
  const gap = () => node('PencilControl').position.y - right.position.y
  player.play('thinking', false, 'ponder')
  step(3)
  const grip = gap()
  step(0.41)
  assert.ok(gap() > grip + 0.7)
  step(0.39)
  assert.ok(Math.abs(gap() - grip) < 0.01)

  player.play('filings', false, 'look-up')
  step(0.4)
  const ray = new THREE.Raycaster()
  for (const name of ['EyeLeft', 'EyeRight']) {
    const eye = node(name)
    const point = eye.getVertexPosition(0, new THREE.Vector3()).applyMatrix4(eye.matrixWorld)
    ray.setFromCamera(point.clone().project(camera), camera)
    const surface = ray.intersectObject(node('SpiritBody'), false)[0]
    assert.ok(surface && point.z > surface.point.z, name)
  }

  player.play('discovery', false)
  step(0.65)
  assert.ok(node('HandLeft').position.y > 0.5 && right.position.y > 0.5)
  const handSize = right.scale.x
  const depth = right.position.z
  player.play('cautious', false)
  step(0.65)
  assert.ok(right.position.z > depth + 0.5 && right.scale.x > handSize * 1.3)
  player.stop()
})

test('现有 GLB 在真实镜头里完整入画，切换任务时手和道具不被截断，减少动态时没有缩放', async () => {
  const { THREE, pose, player, camera } = await loadStage()
  const box = new THREE.Box3(),
    point = new THREE.Vector3()
  const check = (motion: string) => {
    pose.updateMatrixWorld(true)
    pose.traverse((o: any) => {
      if (!o.isMesh) return
      box.setFromObject(o, true)
      if (box.max.y - box.min.y < 0.001) return
      for (const side of [box.min, box.max]) {
        point.copy(side).project(camera)
        assert.ok(Math.max(Math.abs(point.x), Math.abs(point.y)) < 1, motion + ' ' + o.name)
      }
    })
  }
  const sequence = [
    'thinking',
    'finance',
    'filings',
    'comparison',
    'working',
    'gentle_knock',
    'discovery',
    'cautious',
    'finance',
    'filings',
    'comparison',
  ]
  for (const m of sequence) {
    player.play(m, false)
    for (let i = 0; i < 97; i++) {
      player.tick(1 / 30)
      check(m)
    }
  }
  for (const m of sequence) {
    player.play(m, true)
    assert.equal(pose.scale.x, 1)
    check(m)
  }
  // A click can rotate a fully extended prop or hand towards either canvas edge.
  const pivot = new THREE.Group()
  pivot.add(pose)
  const interaction = createInteraction(pivot, { dataset: {} })
  for (const [motion, delay] of [
    ['thinking', 20],
    ['gentle_knock', 18],
    ['cautious', 12],
  ] as const) {
    player.play(motion, false)
    for (let i = 0; i < delay; i++) player.tick(1 / 30)
    interaction.turn()
    for (let i = 0; i < 30; i++) {
      interaction.tick(1 / 60)
      player.tick(1 / 60)
      pivot.updateMatrixWorld(true)
      check(motion + ' while turning')
    }
    assert.equal(pivot.rotation.y, 0)
  }
  player.stop()
})
