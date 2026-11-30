// 各佈置的球場碰撞形狀（只擋球，不擋人）。數值要與 render/arenaLayouts.ts 的外觀一致；
// Rust 伺服器抄一份（server/src/sports/），由固定資料 server/tests/football-script.json 的 court 鎖住。
// 只 import 型別，Node 可以直接載入。
import type { Court } from './ball.ts'

const ARENA_BOUNDS = { minX: -18, maxX: 18, minZ: -12, maxZ: 12 }

/** 足球：球門開口在 x = ±12.5，寬 3、高 2、深 1。 */
export const FOOTBALL = { goalX: 12.5, goalHalfWidth: 1.5, goalHeight: 2, goalDepth: 1, halfLength: 12.5, halfWidth: 7.5 } as const

const goalParts = (s: number) => ({
  posts: [-1.5, 1.5].map((z) => ({ x: s * 12.5, z, r: 0.05, h: 2 })),
  bar: { ax: s * 12.5, az: -1.5, bx: s * 12.5, bz: 1.5, y: 2, r: 0.05 },
  nets: [
    { axis: 'x' as const, at: s * 13.5, from: -1.5, to: 1.5, y0: 0, y1: 2, restitution: 0.1 },
    ...[-1.5, 1.5].map((z) => ({ axis: 'z' as const, at: z, from: Math.min(s * 12.5, s * 13.5), to: Math.max(s * 12.5, s * 13.5), y0: 0, y1: 2, restitution: 0.1 })),
  ],
})

export const FOOTBALL_COURT: Court = {
  bounds: ARENA_BOUNDS,
  ceiling: 8,
  posts: [...goalParts(1).posts, ...goalParts(-1).posts],
  bars: [goalParts(1).bar, goalParts(-1).bar],
  nets: [...goalParts(1).nets, ...goalParts(-1).nets],
  planes: [12.5, -12.5],
}

/** 羽球：雙打外框 13.4×6.1，網在 x = 0。器材（球拍架）在場外 +z 側。 */
export const BADMINTON = {
  halfLength: 6.7,
  halfWidth: 3.05,
  /** 發球位：得分方那一邊的 (±serveX, serveY, 0)。 */
  serveX: 3.5,
  serveY: 1.0,
  /** 兩個球拍架的中心；外觀見 render/sportsProps.ts。 */
  racks: [
    { x: 3.5, z: 4.6 },
    { x: -3.5, z: 4.6 },
  ],
  /** 球拍總數（兩架各一半）。 */
  rackets: 8,
} as const

export const BADMINTON_COURT: Court = {
  bounds: ARENA_BOUNDS,
  ceiling: 12,
  posts: [-3.05, 3.05].map((z) => ({ x: 0, z, r: 0.04, h: 1.55 })),
  bars: [],
  nets: [{ axis: 'x', at: 0, from: -3.05, to: 3.05, y0: 0.77, y1: 1.54, restitution: 0.1 }],
  planes: [],
}

/** 排球：18×9，網在 x = 0（網面 y 1.4～2.43，網底以下球可以穿過）。 */
export const VOLLEYBALL = {
  halfLength: 9,
  halfWidth: 4.5,
  /** 發球位：發球方那一邊的 (±serveX, serveY, 0)。 */
  serveX: 8.5,
  serveY: 2.2,
} as const

export const VOLLEYBALL_COURT: Court = {
  bounds: ARENA_BOUNDS,
  ceiling: 12,
  posts: [-5, 5].map((z) => ({ x: 0, z, r: 0.05, h: 2.55 })),
  bars: [],
  nets: [{ axis: 'x', at: 0, from: -5, to: 5, y0: 1.4, y1: 2.43, restitution: 0.3 }],
  planes: [],
}
