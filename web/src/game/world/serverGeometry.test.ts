// 伺服器（server/src/world.rs）抄自前端的場地與數值，以 server/tests/world-geometry.json 鎖住：
// 前端資料 → 固定資料（這個測試），固定資料 → Rust（world.rs 的 world_matches_shared_geometry）。
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { gameplayModules } from '../gameplay/modules'
import type { GameplayApi } from '../gameplay/types'
import { BELL_JOIN_MS } from './bell'
import { BODY_RADIUS, MIN_DIST, SEPARATE_PER_TICK, TOLERANCE } from './collide'
import { PLAYER_RADIUS, TOOL_SHED_ENTRANCE, TREE_SOLIDS } from './layout'
import { ZONE_IDS, ZONES } from './zones'

const FIXTURE = new URL('../../../../server/tests/world-geometry.json', import.meta.url)
/** 伺服器有記持續時間的動作（其餘只轉送）。 */
const TIMED = ['bow', 'prostrate', 'chant', 'chant_end', 'incense', 'bell', 'kick', 'hit', 'shoot', 'grab', 'flash_step_left', 'flash_step_right', 'wanderer_kick_left', 'wanderer_kick_right']

/** 安裝所有玩法模組，收集每個動作定義的 durationMs；其餘 API 一律是什麼都不做的替身。 */
function actionDurations(): Record<string, number> {
  const durations: Record<string, number> = {}
  const noop: unknown = new Proxy(function () {}, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : noop), apply: () => noop })
  const actions = { register: (def: { id: string; durationMs: number; variants?: readonly string[] }) => {
    // 左右腳這類變體各有自己的動作 id
    for (const id of [def.id, ...(def.variants ?? [])]) durations[id] = def.durationMs
    return () => {}
  } }
  const api = new Proxy({}, { get: (_, key) => (key === 'actions' ? actions : noop) }) as GameplayApi
  for (const m of gameplayModules) m.install(api)
  return Object.fromEntries(
    TIMED.map((id) => {
      expect(durations[id], id).toBeDefined()
      return [id, durations[id]!]
    }),
  )
}

describe('共用固定資料 world-geometry.json', () => {
  it('前端的場地與數值和固定資料一致', () => {
    // MOVE_SPEED 是 GameCore 的內部常數，從原始碼讀
    const core = readFileSync(new URL('../GameCore.ts', import.meta.url), 'utf8')
    const actual = {
      _comment:
        '伺服器抄自前端的場地與數值，由前端資料產生，不要手改。改了場地或數值：在 web/ 執行 UPDATE_FIXTURES=1 npx vitest run src/game/world/serverGeometry.test.ts，再把 server/src/world.rs（碰撞常數在 collide.rs）改到 cargo test 通過。obstacles 已含角色半徑。',
      playerRadius: PLAYER_RADIUS,
      moveSpeed: Number(/^const MOVE_SPEED = ([\d.]+)$/m.exec(core)?.[1]),
      bellJoinMs: BELL_JOIN_MS,
      collide: { bodyRadius: BODY_RADIUS, minDist: MIN_DIST, tolerance: TOLERANCE, separatePerTick: SEPARATE_PER_TICK },
      actionDurationMs: actionDurations(),
      toolShedEntrance: TOOL_SHED_ENTRANCE,
      courtyardTrees: TREE_SOLIDS,
      zones: ZONE_IDS.map((id) => {
        const { bounds, spawn, portals, obstacles } = ZONES[id]
        return { id, bounds, spawn, portals: portals.map(({ rect, to, spawn }) => ({ rect, to, spawn })), obstacles }
      }),
    }
    // 矩形存成 [minX, maxX, minZ, maxZ] 一行
    const json = JSON.stringify(actual, null, 1).replace(/\{\s+"minX": (\S+),\s+"maxX": (\S+),\s+"minZ": (\S+),\s+"maxZ": (\S+)\s+\}/g, '{ "minX": $1, "maxX": $2, "minZ": $3, "maxZ": $4 }')
    if (process.env.UPDATE_FIXTURES === '1') writeFileSync(FIXTURE, json + '\n')
    expect(JSON.parse(JSON.stringify(actual)), '前端場地與 server/tests/world-geometry.json 不同：更新方式見該檔的 _comment').toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')))
  })
})
