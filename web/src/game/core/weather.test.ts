import { describe, expect, it } from 'vitest'
import { DAY_MS } from './skyClock'
import { FLASH_MS, STORM_CHANCE, STORM_MS, STORM_RAMP_MS, doubleFlash, flashIntensity, flashesBetween, storm, stormWindow, thunderDelayMs } from './weather'

/** 從一個實際的伺服器時間附近開始掃描（2026-12-01 起的遊戲日）。 */
const FIRST_DAY = Math.floor(Date.UTC(2026, 11, 1) / DAY_MS)
const DAYS = Array.from({ length: 200 }, (_, i) => FIRST_DAY + i)

describe('weather：全房一致的暴雨', () => {
  it('常數', () => {
    expect(STORM_CHANCE).toBe(0.4)
    expect(STORM_MS).toBe(180_000)
    expect(STORM_RAMP_MS).toBe(20_000)
  })

  it('同一個伺服器時間兩次呼叫結果相同', () => {
    for (const day of DAYS.slice(0, 20)) {
      for (let k = 0; k < 24; k++) {
        const t = day * DAY_MS + k * 60_000 + 1234
        expect(storm(t)).toBe(storm(t))
        expect(flashIntensity(t)).toBe(flashIntensity(t))
      }
    }
  })

  it('掃描 200 個遊戲日：有暴雨的日數比例在 0.3～0.5，時段落在當天之內', () => {
    const stormy = DAYS.map((d) => stormWindow(d)).filter((w) => w !== null)
    expect(stormy.length / DAYS.length).toBeGreaterThanOrEqual(0.3)
    expect(stormy.length / DAYS.length).toBeLessThanOrEqual(0.5)
    for (const d of DAYS) {
      const w = stormWindow(d)
      if (!w) continue
      expect(w.start).toBeGreaterThanOrEqual(d * DAY_MS)
      expect(w.end).toBeLessThanOrEqual((d + 1) * DAY_MS)
      expect(w.end - w.start).toBe(STORM_MS)
    }
  })

  it('暴雨中漸變後為 1、漸變中在 0～1 之間、暴雨外為 0', () => {
    let checked = 0
    for (const d of DAYS) {
      const w = stormWindow(d)
      if (!w) {
        for (let k = 0; k < 48; k++) expect(storm(d * DAY_MS + k * 30_000)).toBe(0)
        continue
      }
      checked++
      expect(storm(w.start - 1)).toBe(0)
      expect(storm(w.end + 1)).toBe(0)
      expect(storm(w.start + STORM_RAMP_MS)).toBe(1)
      expect(storm(w.start + STORM_MS / 2)).toBe(1)
      expect(storm(w.end - STORM_RAMP_MS)).toBe(1)
      const ramp = storm(w.start + STORM_RAMP_MS / 2)
      expect(ramp).toBeGreaterThan(0)
      expect(ramp).toBeLessThan(1)
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('flashesBetween 只回傳暴雨中的時刻，相鄰間隔 6～18 秒；沒有暴雨的日子沒有閃電', () => {
    for (const d of DAYS) {
      const all = flashesBetween(d * DAY_MS, (d + 1) * DAY_MS)
      const w = stormWindow(d)
      if (!w) {
        expect(all).toEqual([])
        continue
      }
      expect(all.length).toBeGreaterThan(3)
      for (const f of all) {
        expect(storm(f)).toBeGreaterThan(0)
        expect(f).toBeGreaterThanOrEqual(w.start)
        expect(f).toBeLessThan(w.end)
      }
      for (let i = 1; i < all.length; i++) {
        const gap = all[i]! - all[i - 1]!
        expect(gap).toBeGreaterThanOrEqual(6_000)
        expect(gap).toBeLessThanOrEqual(18_000)
      }
    }
  })

  it('flashesBetween 是半開區間 [t0, t1)：切成兩段接起來與一次取相同', () => {
    const d = DAYS.find((day) => stormWindow(day))!
    const w = stormWindow(d)!
    const whole = flashesBetween(w.start, w.end)
    const mid = whole[2]!
    expect([...flashesBetween(w.start, mid), ...flashesBetween(mid, w.end)]).toEqual(whole)
    expect(flashesBetween(mid, mid + 1)).toEqual([mid])
  })

  it('flashIntensity：閃電後一下子很亮、約 300 ms 後歸零；暴雨外為 0', () => {
    const d = DAYS.find((day) => stormWindow(day))!
    const f = flashesBetween(d * DAY_MS, (d + 1) * DAY_MS)[0]!
    expect(flashIntensity(f + 20)).toBeGreaterThan(0.5)
    expect(flashIntensity(f + 350)).toBe(0)
    expect(flashIntensity(f - 1)).toBe(0)
    // 閃兩下：中間有暗下去的時候
    const samples = Array.from({ length: 30 }, (_, i) => flashIntensity(f + i * 10))
    const dips = samples.findIndex((v, i) => i > 2 && v < 0.2)
    expect(dips).toBeGreaterThan(0)
    expect(samples.slice(dips).some((v) => v > 0.5)).toBe(true)
    const calm = DAYS.find((day) => !stormWindow(day))!
    expect(flashIntensity(calm * DAY_MS + 600_000)).toBe(0)
  })

  it('flashIntensity 與 flashesBetween 同一個排程：每個時刻都等於「最近 300 ms 內最後一道」的亮度（含跨日與強制暴雨）', () => {
    const reference = (t: number, forced: boolean) => {
      const recent = flashesBetween(t - FLASH_MS, t + 1, forced)
      const last = recent[recent.length - 1]
      return last === undefined ? 0 : doubleFlash(t - last)
    }
    for (const forced of [false, true]) {
      for (const d of DAYS.slice(0, 6)) {
        const flashes = flashesBetween(d * DAY_MS, (d + 1) * DAY_MS, forced)
        const times = [d * DAY_MS, d * DAY_MS + 5, (d + 1) * DAY_MS - 1, ...flashes.flatMap((f) => [f - 1, f, f + 1, f + 120, f + 299, f + 300, f + 301])]
        for (const t of times) expect(flashIntensity(t, forced)).toBe(reference(t, forced))
      }
    }
  })

  it('強制暴雨（開發用 ?storm=1）：沒有暴雨的日子也有閃電，間隔同樣 6～18 秒', () => {
    const calm = DAYS.find((day) => !stormWindow(day))!
    const t0 = calm * DAY_MS + 300_000
    const forced = flashesBetween(t0, t0 + 120_000, true)
    expect(forced.length).toBeGreaterThan(5)
    for (let i = 1; i < forced.length; i++) {
      expect(forced[i]! - forced[i - 1]!).toBeGreaterThanOrEqual(6_000)
      expect(forced[i]! - forced[i - 1]!).toBeLessThanOrEqual(18_000)
    }
    expect(flashIntensity(forced[0]! + 20, true)).toBeGreaterThan(0.5)
  })

  it('雷聲在閃電後 1～3 秒傳來，同一道閃電各客戶端相同', () => {
    for (let k = 0; k < 50; k++) {
      const f = FIRST_DAY * DAY_MS + k * 7777
      const d = thunderDelayMs(f)
      expect(d).toBe(thunderDelayMs(f))
      expect(d).toBeGreaterThanOrEqual(1_000)
      expect(d).toBeLessThanOrEqual(3_000)
    }
  })
})
