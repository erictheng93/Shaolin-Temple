import { describe, expect, it } from 'vitest'
import { DAY_MS, skyClock } from './skyClock'

describe('skyClock', () => {
  it('午夜全黑、正午全亮、晨昏有暖色', () => {
    expect(skyClock(0)).toEqual({ season: 0, night: 1, glow: 0 })
    expect(skyClock(DAY_MS * 0.5)).toEqual({ season: 0, night: 0, glow: 0 })
    expect(skyClock(DAY_MS * 0.22).glow).toBeCloseTo(1)
    expect(skyClock(DAY_MS * 0.78).glow).toBeCloseTo(1)
  })

  it('每天換一季、四天一輪，換季的那一刻是深夜', () => {
    expect([0, 1, 2, 3, 4].map((d) => skyClock(DAY_MS * (d + 0.5)).season)).toEqual([0, 1, 2, 3, 0])
    expect(skyClock(DAY_MS * 2 - 1).night).toBe(1)
    expect(skyClock(DAY_MS * 2).night).toBe(1)
  })

  it('天色連續，沒有跳變', () => {
    for (let p = 0; p < 1; p += 0.001) {
      expect(Math.abs(skyClock(DAY_MS * (p + 0.001)).night - skyClock(DAY_MS * p).night)).toBeLessThan(0.02)
    }
  })
})
