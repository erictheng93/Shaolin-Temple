import { describe, expect, it } from 'vitest'
import { ADAPTIVE_LEVELS, AdaptiveQuality } from './AdaptiveQuality'

/** 以固定幀間隔跑一段時間，回傳結束時間。 */
function run(a: AdaptiveQuality, from: number, durationMs: number, intervalMs: number, targetMs = 1000 / 30): number {
  let now = from
  for (; now < from + durationMs; now += intervalMs) a.sample(now, intervalMs, targetMs)
  return now
}

describe('AdaptiveQuality', () => {
  const lowest = ADAPTIVE_LEVELS.length - 1

  it('持續變慢時逐級降低，恢復順暢後慢慢升回，升級失敗會延長等待', () => {
    const a = new AdaptiveQuality()
    let now = run(a, 0, 20_000, 33) // 順暢：維持完整畫質
    expect(a.level).toBe(0)

    now = run(a, now, 5_000, 60) // 約 17 FPS：幾秒內降級
    expect(a.level).toBeGreaterThanOrEqual(1)
    now = run(a, now, 60_000, 60)
    expect(a.level).toBe(lowest) // 最多降到最低一級

    now = run(a, now, 20_000, 33) // 恢復順暢但未滿 30 秒：不升
    expect(a.level).toBe(lowest)
    now = run(a, now, 15_000, 33)
    expect(a.level).toBe(lowest - 1)

    now = run(a, now, 5_000, 60) // 升回去馬上又撐不住
    expect(a.level).toBe(lowest)
    now = run(a, now, 45_000, 33) // 這次要等 60 秒才再試
    expect(a.level).toBe(lowest)
    run(a, now, 20_000, 33)
    expect(a.level).toBe(lowest - 1)
  })

  it('75 Hz 螢幕的正常幀間隔與切到背景的長間隔都不會觸發降級', () => {
    const a = new AdaptiveQuality()
    const now = run(a, 0, 30_000, 26.7, 1000 / 60)
    expect(a.level).toBe(0)
    a.sample(now + 60_000, 60_000, 1000 / 60) // 背景一分鐘後回來
    run(a, now + 60_000, 10_000, 16.7, 1000 / 60)
    expect(a.level).toBe(0)
  })

  it('可指定起始等級（限制在範圍內），順暢一段時間後升回', () => {
    expect(new AdaptiveQuality().level).toBe(0)
    expect(new AdaptiveQuality(1).level).toBe(1)
    expect(new AdaptiveQuality(99).level).toBe(lowest)
    const a = new AdaptiveQuality(1)
    run(a, 0, 45_000, 33)
    expect(a.level).toBe(0)
  })

  it('minLevel 以上不再升級（觸控裝置不升到完整解析度）', () => {
    const a = new AdaptiveQuality(1, 1)
    let now = run(a, 0, 20_000, 33)
    expect(a.level).toBe(1)
    now = run(a, now, 5_000, 60)
    const lowered = a.level
    expect(lowered).toBeGreaterThan(1)
    run(a, now, 200_000, 33) // 降下去之後可以升回，但只到 minLevel
    expect(a.level).toBe(1)
    expect(new AdaptiveQuality(0, 2).level).toBe(2)
  })

  it('setMinLevel：提高下限會把等級拉到下限並回報改變；等級已在下限以上則不變', () => {
    const a = new AdaptiveQuality()
    expect(a.setMinLevel(1)).toBe(true)
    expect(a.level).toBe(1)
    expect(a.setMinLevel(1)).toBe(false)
    expect(a.setMinLevel(0)).toBe(false) // 降低下限不動等級
    expect(a.level).toBe(1)
    const b = new AdaptiveQuality(3)
    expect(b.setMinLevel(1)).toBe(false)
    expect(b.level).toBe(3)
  })

  it('setMinLevel：降低下限後等級不跳回，順暢約 30 秒才升到新下限，且不低於下限', () => {
    const a = new AdaptiveQuality(1, 1)
    let now = run(a, 0, 20_000, 33)
    expect(a.setMinLevel(0)).toBe(false)
    expect(a.level).toBe(1)
    now = run(a, now, 10_000, 33)
    expect(a.level).toBe(1) // 剛放寬，還沒順暢夠久
    run(a, now, 40_000, 33)
    expect(a.level).toBe(0)

    const b = new AdaptiveQuality()
    b.setMinLevel(2)
    run(b, 0, 300_000, 33)
    expect(b.level).toBe(2) // 順暢再久也不低於下限
  })

  it('穩定很久之後才變慢視為過熱：隔 10 分鐘才升回，不是 30 秒', () => {
    const a = new AdaptiveQuality()
    let now = run(a, 0, 180_000, 33)
    expect(a.level).toBe(0)
    now = run(a, now, 3_000, 60)
    const hot = a.level
    expect(hot).toBeGreaterThanOrEqual(1)
    now = run(a, now, 300_000, 33) // 順暢 5 分鐘：仍不升
    expect(a.level).toBe(hot)
    run(a, now, 320_000, 33)
    expect(a.level).toBe(hot - 1)
  })
})

describe('AdaptiveQuality：幀率上限改變', () => {
  const idle = [50, 100] // 閒置 20／10 FPS

  it.each(idle)('從 %i ms 的閒置喚醒，不論落在取樣視窗的哪個位置都不降級', (ms) => {
    for (let phase = 0; phase < 2400; phase += ms) {
      const a = new AdaptiveQuality()
      let now = run(a, 0, 6000, 33)
      now = run(a, now, 3000 + phase, ms, ms)
      a.sample(now, ms, 1000 / 30) // 喚醒後第一幀仍是舊的長間隔
      run(a, now + 33, 5000, 33)
      expect(a.level, `phase ${phase}`).toBe(0)
    }
  })

  it('慢的裝置即使在操作與閒置之間來回，操作中仍會降級', () => {
    const a = new AdaptiveQuality()
    let now = run(a, 0, 3000, 60)
    for (let i = 0; i < 3; i++) {
      now = run(a, now, 8000, 60) // 操作中只跑到約 17 FPS（觸控裝置至少維持 8 秒）
      now = run(a, now, 4000, 50, 50)
    }
    expect(a.level).toBeGreaterThanOrEqual(2)
  })
})
