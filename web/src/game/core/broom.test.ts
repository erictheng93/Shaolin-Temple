import { expect, it } from 'vitest'
import { applyBroomMessage, broomInteract, pickBroomRecipient } from './broom'

function player(id: string, x: number) {
  return { id, x, z: 0, zone: 'courtyard', broom: false, avatar: { root: { visible: true } }, anim: { clip: '' as string | null } }
}

it('持掃帚按 E 時空車優先；車開走後才交給旁人；沒掃帚不看車', () => {
  const s = (nearCar: boolean, nearShed = false, canGarden = true) =>
    ({ ride: () => ({ nearCar, booth: null }), nearShed: () => nearShed, canGarden: () => canGarden })
  const atBooth = { ...s(false), ride: () => ({ nearCar: false, booth: { left: [0, 0, 0, 0] } }) }
  expect(broomInteract(true, atBooth)).toBe('ride')
  expect(broomInteract(true, s(true, true))).toBe('ride')
  expect(broomInteract(true, s(false))).toBe('release')
  expect(broomInteract(true, s(false, true))).toBe('shed')
  expect(broomInteract(false, s(true, true))).toBe('shed')
  expect(broomInteract(false, s(true))).toBe('other')
  expect(broomInteract(true, s(false, false, false))).toBe('other')
})

it('交接廣播同時更新送出者與接收者，涵蓋本機收送與旁觀', () => {
  const a = player('a', 1), b = player('b', 2)
  const remotes = new Map([[a.id, a], [b.id, b]])
  let hasBroom = true
  const give = (id: string, to: string) => { hasBroom = applyBroomMessage({ id, held: false, to }, 'self', hasBroom, remotes) }
  give('self', 'a')
  expect([hasBroom, a.broom, b.broom]).toEqual([false, true, false])
  give('a', 'b')
  expect([hasBroom, a.broom, b.broom]).toEqual([false, false, true])
  give('b', 'self')
  expect([hasBroom, a.broom, b.broom]).toEqual([true, false, false])
})

it('挑選兩公尺內最近的合格玩家，包含距離邊界', () => {
  const edge = player('edge', 2), near = player('near', 1)
  const hidden = player('hidden', .2)
  hidden.avatar.root.visible = false
  const knocked = player('knocked', .3)
  knocked.anim.clip = 'knocked_down'
  const remotes = [near, edge, hidden, knocked, player('driver', .4),
    { ...player('hall', .5), zone: 'hall' }, { ...player('holder', .6), broom: true }]
  const pick = () => pickBroomRecipient(0, 0, remotes, (id) => id === 'driver' ? {} : null)
  expect(pick()).toBe(near)
  near.broom = true
  expect(pick()).toBe(edge)
  edge.x = 2.01
  expect(pick()).toBeNull()
})
