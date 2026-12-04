import { describe, expect, it } from 'vitest'
import {
  MERIT_MAX,
  MERIT_RULES,
  applyMerit,
  clampMeritWire,
  isKnockDriver,
  isMerit,
} from './merit'

describe('功德規則', () => {
  it('規則數值', () => {
    expect(MERIT_RULES).toEqual({ bow: 1, prostrate: 3, chant: 5, incense: 3, bell: 1, hitPedestrian: -3 })
    expect(MERIT_MAX).toBe(999_999)
  })
  it('applyMerit 夾在 0..MAX', () => {
    expect(applyMerit(2, -3)).toBe(0)
    expect(applyMerit(MERIT_MAX, 5)).toBe(MERIT_MAX)
    expect(applyMerit(2, 3)).toBe(5)
  })
  it('isMerit 只收 0..MAX 的整數', () => {
    expect(isMerit(0)).toBe(true)
    expect(isMerit(MERIT_MAX)).toBe(true)
    for (const v of [-1, 1.5, '3', MERIT_MAX + 1, NaN, null, undefined]) expect(isMerit(v)).toBe(false)
  })
  it('clampMeritWire', () => {
    expect(clampMeritWire(1e9)).toBe(MERIT_MAX)
    expect(clampMeritWire(7)).toBe(7)
    for (const v of [-1, 1.5, '3', NaN, Infinity, null]) expect(clampMeritWire(v)).toBeNull()
  })
  it('isKnockDriver', () => {
    expect(isKnockDriver(null, { x: 0, z: 0 })).toBe(false)
    expect(isKnockDriver({ x: 1.9, z: 0 }, { x: 0, z: 0 })).toBe(true)
    expect(isKnockDriver({ x: 2.1, z: 0 }, { x: 0, z: 0 })).toBe(false)
  })
})
