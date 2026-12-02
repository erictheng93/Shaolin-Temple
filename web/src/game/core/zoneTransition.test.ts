import { expect, it } from 'vitest'
import { freezeForZoneFade } from './zoneTransition'

it.each(['flash_step_left', 'flash_step_right'])('轉場開始時取消 %s 的剩餘位移並鎖住移動', (clip) => {
  const local = { anim: { clip: clip as string | null }, lockedUntil: 0 }
  freezeForZoneFade(local, 1234)
  expect(local).toEqual({ anim: { clip: null }, lockedUntil: 1234 })
})

it('其他片段保留，只鎖住移動', () => {
  const local = { anim: { clip: 'jump' as string | null }, lockedUntil: 0 }
  freezeForZoneFade(local, 1234)
  expect(local).toEqual({ anim: { clip: 'jump' }, lockedUntil: 1234 })
})
