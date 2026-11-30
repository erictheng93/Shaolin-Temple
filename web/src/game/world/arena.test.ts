import { describe, expect, it } from 'vitest'
import { ARENA_LAYOUT_COUNT } from '../net/protocol'
import { ARENA_LAYOUTS, normalizeArenaLayout } from './arena'

describe('演武場佈置清單', () => {
  it('長度與編號對得上協定', () => {
    expect(ARENA_LAYOUTS.length).toBe(ARENA_LAYOUT_COUNT)
    ARENA_LAYOUTS.forEach((l, i) => expect(l.id).toBe(i))
    expect(ARENA_LAYOUTS.map((l) => l.key)).toEqual(['empty', 'football', 'badminton', 'basketball', 'volleyball', 'dodgeball'])
  })
  it('不認得的編號當空場', () => {
    for (const n of [ARENA_LAYOUT_COUNT, 200, 255]) expect(normalizeArenaLayout(n)).toBe(0)
    expect(normalizeArenaLayout(2)).toBe(2)
  })
})
