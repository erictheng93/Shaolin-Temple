import { describe, expect, it } from 'vitest'
import { ArenaState } from './arenaState'

describe('ArenaState', () => {
  it('相同值不通知；不認得的編號當空場；reset 造成改變也通知', () => {
    const seen: number[] = []
    const s = new ArenaState((n) => seen.push(n))
    expect(s.set(1)).toBe(true)
    expect(s.set(1)).toBe(false)
    expect(s.set(200)).toBe(true)
    expect(s.layout).toBe(0)
    s.set(2)
    s.reset()
    expect(s.layout).toBe(0)
    expect(seen).toEqual([1, 0, 2, 0])
  })
  it('已是空場時 reset 不通知', () => {
    const seen: number[] = []
    new ArenaState((n) => seen.push(n)).reset()
    expect(seen).toEqual([])
  })
})
