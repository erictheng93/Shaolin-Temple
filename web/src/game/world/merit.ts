// 功德規則：純函式，不依賴 Three.js／DOM（mock 伺服器在 Node 也會匯入）。

/** 各行為的功德增減。 */
export const MERIT_RULES = {
  bow: 1,
  prostrate: 3,
  chant: 5,
  incense: 3,
  bell: 1,
  hitPedestrian: -3,
} as const

export type MeritReason = keyof typeof MERIT_RULES

/** 功德上限；下限為 0。 */
export const MERIT_MAX = 999_999

/** 撞飛事件與車輛的距離在此範圍內，視為該車駕駛撞的。 */
export const KNOCK_DRIVER_RADIUS = 2.0

/** 加上增減量後夾在 0..MERIT_MAX。 */
export function applyMerit(v: number, delta: number): number {
  return Math.min(MERIT_MAX, Math.max(0, v + delta))
}

/** 是否為 0..MERIT_MAX 的整數（上行嚴格驗證用）。 */
export function isMerit(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MERIT_MAX
}

/** 下行寬鬆驗證：非負整數夾到上限；其他回 null。 */
export function clampMeritWire(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return null
  return Math.min(v, MERIT_MAX)
}

/** 撞飛事件的位置離車輛是否夠近，車輛為 null 時一律 false。 */
export function isKnockDriver(
  car: { x: number; z: number } | null,
  knock: { x: number; z: number },
): boolean {
  if (!car) return false
  return Math.hypot(car.x - knock.x, car.z - knock.z) <= KNOCK_DRIVER_RADIUS
}
