import { DAY_MS } from './skyClock'

/**
 * 天氣（純函式）：由伺服器時間推出暴雨與遠處的閃電，同房的人看到同一場雨、同一道閃電，不經協定（與 skyClock 同一模式）。
 * 每個遊戲日（DAY_MS）以日序的雜湊決定有沒有暴雨與開始時刻；一場 STORM_MS，前後各 STORM_RAMP_MS 漸變。
 * 開發用的強制暴雨（網址 ?storm=1）由 GameCore 讀取，這裡的 forced 參數只決定閃電排程。
 */

/** 一個遊戲日有暴雨的機率。 */
export const STORM_CHANCE = 0.4
/** 一場暴雨的長度（含前後漸變）。 */
export const STORM_MS = 180_000
/** 暴雨開始與結束的漸變時間。 */
export const STORM_RAMP_MS = 20_000
/** 遠處閃電的間隔範圍（毫秒）。 */
const FLASH_GAP_MS = [6_000, 18_000] as const
/** 一道閃電（閃白兩下）的長度。 */
export const FLASH_MS = 300

/** 兩個整數的 32 位元雜湊 → [0, 1)。全房一致只靠它，不能用 Math.random。 */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x632be5ab) | 0, 0xc2b2ae35)
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** 第 day 個遊戲日（floor(伺服器時間 / DAY_MS)）的暴雨時段；那天沒有暴雨時為 null。時段完全落在當天之內。 */
export function stormWindow(day: number): { start: number; end: number } | null {
  if (hash01(day, 0) >= STORM_CHANCE) return null
  const start = day * DAY_MS + Math.floor(hash01(day, 1) * (DAY_MS - STORM_MS))
  return { start, end: start + STORM_MS }
}

/** 暴雨強度 0～1（漸變用 smoothstep）：伺服器時間（Unix 毫秒）相同，結果就相同。 */
export function storm(serverNow: number): number {
  const w = stormWindow(Math.floor(serverNow / DAY_MS))
  if (!w || serverNow < w.start || serverNow >= w.end) return 0
  const x = Math.min(1, (serverNow - w.start) / STORM_RAMP_MS, (w.end - serverNow) / STORM_RAMP_MS)
  return x * x * (3 - 2 * x)
}

/**
 * [t0, t1) 之間遠處閃電的時刻（伺服器 Unix 毫秒，由小到大）：只在暴雨漸變完成的那一段，每 6～18 秒一道，
 * 每一道的間隔由日序與序號雜湊決定，全房一致。forced 為 true（強制暴雨）時整天都當暴雨。
 */
export function flashesBetween(t0: number, t1: number, forced = false): number[] {
  const out: number[] = []
  if (t1 <= t0) return out
  const lastDay = Math.floor((t1 - 1) / DAY_MS)
  for (let day = Math.floor(t0 / DAY_MS); day <= lastDay; day++) {
    const w = forced ? { start: day * DAY_MS - STORM_RAMP_MS, end: (day + 1) * DAY_MS + STORM_RAMP_MS } : stormWindow(day)
    if (!w) continue
    const end = w.end - STORM_RAMP_MS
    let f = w.start + STORM_RAMP_MS
    for (let k = 0; ; k++) {
      f += FLASH_GAP_MS[0] + Math.floor(hash01(day, 100 + k) * (FLASH_GAP_MS[1] - FLASH_GAP_MS[0]))
      if (f >= end || f >= t1) break
      if (f >= t0) out.push(f)
    }
  }
  return out
}

/** 一道閃電開始後 ms 毫秒的亮度（0～1）：瞬間亮起、閃白兩下，共約 FLASH_MS。被劈的那一下也用同一個形狀。 */
export function doubleFlash(ms: number): number {
  const pulse = (a: number, b: number, peak: number) => {
    if (ms < a || ms >= b) return 0
    const u = (ms - a) / (b - a)
    return peak * (1 - u) * (1 - u)
  }
  return Math.max(pulse(0, 110, 1), pulse(150, FLASH_MS, 0.8))
}

/** 此刻遠處閃電造成的閃白（0～1）。 */
export function flashIntensity(serverNow: number, forced = false): number {
  const recent = flashesBetween(serverNow - FLASH_MS, serverNow + 1, forced)
  const last = recent[recent.length - 1]
  return last === undefined ? 0 : doubleFlash(serverNow - last)
}

/** 閃電之後多久聽到雷聲（1～3 秒，依閃電時刻雜湊，全房一致）。 */
export function thunderDelayMs(flashAt: number): number {
  return 1_000 + Math.floor(hash01(flashAt % 2_147_483_647, 31_337) * 2_000)
}
