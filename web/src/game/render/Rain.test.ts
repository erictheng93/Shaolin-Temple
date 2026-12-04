import { describe, expect, it } from 'vitest'
import { wrap } from './Rain'

describe('雨絲的位移取模', () => {
  it('落在 [0, size)，負數也是；長時間後仍與方塊整數倍對齊（不會整片橫移）', () => {
    expect(wrap(-14 * 3.5, 20)).toBeCloseTo(11)
    expect(wrap(2.2 * 1e6, 30)).toBeCloseTo((2.2e6) % 30)
    for (const t of [0, 0.016, 427.9, 428.6, 1e5 + 0.5]) {
      for (const [v, size] of [[2.2, 30], [-14, 20], [0.9, 30]] as const) {
        const w = wrap(v * t, size)
        expect(w).toBeGreaterThanOrEqual(0)
        expect(w).toBeLessThan(size)
        // 下一幀的位移只差 v × dt（取模後在方塊上連續）
        const next = wrap(v * (t + 0.016), size)
        const step = Math.min(Math.abs(next - w), size - Math.abs(next - w))
        expect(step).toBeCloseTo(Math.abs(v * 0.016), 6)
      }
    }
  })
})
