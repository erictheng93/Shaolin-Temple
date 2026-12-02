import { describe, expect, it } from 'vitest'
import { AnimationSystem, createAnimState } from './AnimationSystem'
import { FACE_CALM, FACE_DIZZY, PROP_INCENSE, PROP_NONE, type AvatarRig } from '../render/AvatarFactory'

const makeRig = () => {
  const rotation = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }) } }
  return { pivot: { rotation, position: { y: 0 } }, head: { rotation: { ...rotation } }, lift: 0, face: 0, prop: 0, propAngle: 0 } as unknown as AvatarRig
}

describe('nod 片段', () => {
  const rotationAt = (p: number) => {
    const sys = new AnimationSystem()
    const state = createAnimState()
    const rig = makeRig()
    sys.play(state, 'nod', 0, 1200)
    sys.apply(rig, state, p * 1200, 0, 0)
    return rig.pivot.rotation.x
  }

  it('頭尾收斂到 0，中段小幅前傾', () => {
    expect(rotationAt(0)).toBe(0)
    expect(rotationAt(1)).toBeCloseTo(0, 10)
    const mid = rotationAt(0.25)
    expect(mid).toBeGreaterThan(0)
    expect(Math.abs(mid)).toBeLessThan(0.3)
  })
})

describe('knocked 片段', () => {
  it.each(['knocked', 'knockedLong'])('%s 飛行中點最高，抵達落點後屈身再站起', (clip) => {
    const sys = new AnimationSystem()
    const state = createAnimState()
    const rig = makeRig()
    sys.play(state, clip, 0, 1800)

    sys.apply(rig, state, 450, 0, 0)
    expect(rig.lift).toBeCloseTo(9.81 * 0.45 ** 2 / 2)
    expect(rig.pivot.rotation.x).toBeCloseTo(clip === 'knockedLong' ? -0.85 : Math.PI)
    sys.apply(rig, state, 900, 0, 0)
    expect(rig.lift).toBe(0)
    const standing = rig.pivot.position.y
    sys.apply(rig, state, 1050, 0, 0)
    expect(rig.pivot.position.y).toBeLessThan(standing)

    // p = 1.0 (1800ms 結束)
    sys.apply(rig, state, 1800, 0, 0)
    expect(rig.lift).toBe(0)
    expect(rig.pivot.rotation.x).toBe(0)
    expect(rig.pivot.rotation.y).toBe(0)
    expect(rig.pivot.rotation.z).toBe(0)
  })

  it('apply() 每幀把 lift 重設為 0', () => {
    const sys = new AnimationSystem()
    const state = createAnimState()
    const rig = makeRig()
    rig.lift = 2.5
    sys.apply(rig, state, 0, 0, 0)
    expect(rig.lift).toBe(0)
  })
})

describe('apply() 每幀重設', () => {
  it('臉、手上的東西與槌的角度每幀回到預設，沒有片段時不殘留', () => {
    const sys = new AnimationSystem()
    const state = createAnimState()
    const rig = makeRig()
    Object.assign(rig, { face: FACE_DIZZY, prop: PROP_INCENSE, propAngle: 1 })
    sys.apply(rig, state, 0, 0, 0)
    expect(rig.face).toBe(FACE_CALM)
    expect(rig.prop).toBe(PROP_NONE)
    expect(rig.propAngle).toBe(0)
  })

  it('knocked 片段進行中是暈眩臉；本機走動（moving）會中斷片段並回到平常的臉', () => {
    const sys = new AnimationSystem()
    const state = createAnimState()
    const rig = makeRig()
    sys.play(state, 'knocked', 0, 1800)
    sys.apply(rig, state, 900, 0, 0)
    expect(rig.face).toBe(FACE_DIZZY)
    state.moving = true
    sys.apply(rig, state, 1000, 0.016, 0)
    expect(state.clip).toBeNull()
    expect(rig.face).toBe(FACE_CALM)
  })
})

describe('jump 片段', () => {
  it('邊走邊跳：keepWhileMoving 的片段走路時不取消，一般片段會', async () => {
    const { jumpClip, JUMP_MS } = await import('../gameplay/modules/jump')
    const sys = new AnimationSystem()
    sys.registerClip('jump', jumpClip, true)
    const state = createAnimState()
    const rig = makeRig()
    state.moving = true
    sys.play(state, 'jump', 0, JUMP_MS)
    sys.apply(rig, state, JUMP_MS / 2, 0, 0)
    expect(state.clip).toBe('jump')
    expect(rig.lift).toBeCloseTo(0.45)
    expect(rig.pivot.rotation.x).toBeGreaterThan(0.1)
    sys.play(state, 'bow', 0, 2200)
    sys.apply(rig, state, 100, 0, 0)
    expect(state.clip).toBeNull()
  })

  it('起跳前與落地後不離地，結束後回到地面', async () => {
    const { jumpClip, JUMP_MS } = await import('../gameplay/modules/jump')
    const sys = new AnimationSystem()
    sys.registerClip('jump', jumpClip, true)
    const state = createAnimState()
    const rig = makeRig()
    sys.play(state, 'jump', 0, JUMP_MS)
    for (const p of [0.05, 0.95]) {
      sys.apply(rig, state, p * JUMP_MS, 0, 0)
      expect(rig.lift).toBe(0)
    }
    sys.apply(rig, state, JUMP_MS, 0, 0)
    expect(state.clip).toBeNull()
    expect(rig.lift).toBe(0)
  })
})
