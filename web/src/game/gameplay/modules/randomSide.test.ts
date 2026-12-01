import { expect, it, vi } from 'vitest'
import { jumpModule } from './jump'
import { setup } from './testHarness'
import { wandererKickModule } from './wandererKick'

it.each([
  [jumpModule, 'flash_step'],
  [wandererKickModule, 'wanderer_kick'],
] as const)('%s 每次施放選一次方向，兩側共用冷卻，遠端沿用同一片段', (module, id) => {
  const { actions } = setup(module)
  expect(actions.list().filter(action => action.id.startsWith(id)).map(action => action.id)).toEqual([id])
  const random = vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValueOnce(0.99)
  try {
    for (const [now, side] of [[0, 'left'], [1000, 'right']] as const) {
      const action = actions.tryBegin(id, now)!
      expect(action.id).toBe(id + '_' + side)
      expect(action.animation).toBe(action.id)
      expect(actions.playback(action.id)?.animation).toBe(action.animation)
      expect(actions.tryBegin(id, now + 1)).toBeNull()
    }
    expect(random).toHaveBeenCalledTimes(2)
  } finally {
    random.mockRestore()
  }
})
