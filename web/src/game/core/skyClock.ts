/** 一輪日夜的長度。四季每過一天換一季（在午夜最暗時切換，不需要漸變），四天一輪。 */
export const DAY_MS = 24 * 60_000

export interface SkyClock {
  /** 0 春、1 夏、2 秋、3 冬。 */
  season: number
  /** 0 白天、1 深夜。 */
  night: number
  /** 晨昏的暖色程度：日出與日落正中間為 1，白天與深夜為 0。 */
  glow: number
}

/** 夜色（0～1）對應的曝光倍率；夜裡要維持亮度的東西（燈籠）除以它。 */
export const nightExposure = (night: number) => 1 - 0.7 * night

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** 由伺服器時間（Unix 毫秒）推出天色與季節：同房的人看到同一個時刻，不需要協定。一天的開頭是午夜。 */
export function skyClock(serverNow: number): SkyClock {
  const day = serverNow / DAY_MS
  const phase = day - Math.floor(day)
  // 夜晚約佔三分之一
  const light = smooth(0.17, 0.27, phase) * (1 - smooth(0.73, 0.83, phase))
  return { season: ((Math.floor(day) % 4) + 4) % 4, night: 1 - light, glow: 4 * light * (1 - light) }
}
