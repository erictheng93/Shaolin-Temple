import { expect, it } from 'vitest'
import { isTitleTrack, tierOf, tracks } from './titles'

it('uses the shared thresholds at every boundary', () => {
  expect(isTitleTrack('unknown')).toBe(false)
  for (const { id, tiers } of tracks) {
    expect(isTitleTrack(id)).toBe(true)
    expect(tierOf(id, 0)).toBe(0)
    tiers.forEach((limit, i) => {
      expect(tierOf(id, limit - 1)).toBe(i)
      expect(tierOf(id, limit)).toBe(i + 1)
    })
  }
})
