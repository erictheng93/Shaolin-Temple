import { expect, it } from 'vitest'
import { createAnimState } from '../../anim/AnimationSystem'
import { bearShakeModule } from './bearShake'
import { makeRig, setup } from './testHarness'

it('依動作開始時間選取骨骼片段，兩秒後恢復一般角色', () => {
  const { anim, actions } = setup(bearShakeModule)
  const action = actions.list()[0]!
  const rig = makeRig()
  const state = createAnimState()
  anim.play(state, action.animation, 0, action.durationMs)
  for (const [ms, phase] of [[200, 'start'], [1000, 'loop'], [1800, 'end']] as const) {
    anim.apply(rig, state, ms, 0, 0)
    expect(rig.danceClip).toBe('bear_shake_' + phase)
    expect(rig.danceProgress).toBeCloseTo(0.5)
  }
  anim.apply(rig, state, 2000, 0, 0)
  expect(rig.danceClip).toBeUndefined()
})
