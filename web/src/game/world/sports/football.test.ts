/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Ball } from '../ball'
import { DRIBBLE_BOOST, FOOTBALL_BALL, Football, GOAL_STEPS, STUCK_STEPS, dribble } from './football'
import type { Outcome, PlayerView } from './types'

const R = FOOTBALL_BALL.radius
const ball = (x: number, z: number, vx = 0, vz = 0, y = R): Ball => ({ x, y, z, vx, vy: 0, vz })
const body = (x = 0, z = 0, vx = 0, vz = 0) => ({ x, z, vx, vz })
const pv = (team: number, x: number, z: number, id = `p${team}`, n = team): PlayerView => ({ id, n, x, z, vx: 0, vz: 0, team })
const RIGHT = Math.PI / 2
const LEFT = -Math.PI / 2

describe('dribble', () => {
  it('球在圓內：推到圓外（距離剛好 0.3 + 半徑）', () => {
    const b = ball(0.2, 0)
    expect(dribble(b, body(), R)).toBe(true)
    expect(b.x).toBeCloseTo(0.3 + R, 12)
    expect(b.z).toBe(0)
  })
  it('球在圓外：不碰', () => {
    const b = ball(0.5, 0)
    expect(dribble(b, body(), R)).toBe(false)
    expect(b.x).toBe(0.5)
  })
  it('迎面滾來的球被停下（不會被彈回去）', () => {
    const b = ball(0.35, 0, -3, 0)
    expect(dribble(b, body(), R)).toBe(true)
    expect(b.vx).toBeCloseTo(0, 12)
  })
  it('人往球走：球得到 1.15 倍的速度', () => {
    const b = ball(0.3, 0)
    dribble(b, body(0, 0, 4, 0), R)
    expect(b.vx).toBeCloseTo(4 * DRIBBLE_BOOST, 12)
  })
  it('比人快的球不被拉回', () => {
    const b = ball(0.3, 0, 8, 0)
    dribble(b, body(0, 0, 4, 0), R)
    expect(b.vx).toBe(8)
  })
  it('人站著不動：不給球速度', () => {
    const b = ball(0.3, 0)
    dribble(b, body(), R)
    expect(b.vx).toBe(0)
    expect(b.vz).toBe(0)
  })
  it('人背向球走：不給球往人的方向的速度', () => {
    const b = ball(0.3, 0)
    dribble(b, body(0, 0, -4, 0), R)
    expect(b.vx).toBe(0)
  })
  it('切線方向的速度不變', () => {
    const b = ball(0.3, 0, 0, 2)
    dribble(b, body(0, 0, 4, 0), R)
    expect(b.vz).toBe(2)
  })
  it('球太高（y ≥ 0.5）碰不到，剛好低於才碰', () => {
    expect(dribble(ball(0.2, 0, 0, 0, 0.5), body(), R)).toBe(false)
    expect(dribble(ball(0.2, 0, 0, 0, 0.49), body(), R)).toBe(true)
  })
  it('球與人同一點：沿 +x 推出、不出現 NaN', () => {
    const b = ball(1, 1)
    expect(dribble(b, body(1, 1, 2, 0), R)).toBe(true)
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) expect(Number.isFinite(b[k]), k).toBe(true)
    expect(b.x).toBeCloseTo(1.41, 12)
    expect(b.z).toBe(1)
  })
})

/** 建一場開球：凍結已過、場上沒人。 */
const ready = (): Football => {
  const f = new Football()
  for (let i = 0; i < 60; i++) f.step([])
  return f
}
/** 把球放到指定位置與速度（球不再凍結）。 */
const put = (f: Football, x: number, z: number, vx = 0, vz = 0, y = R) => Object.assign(f.balls[0]!, { x, y, z, vx, vy: 0, vz })
/** 往前走直到出現進球或步數用完，回傳（進球的）結果與步數。 */
const runUntilGoal = (f: Football, players: PlayerView[] = [], max = 400): { out: Outcome | null; steps: number } => {
  for (let i = 1; i <= max; i++) {
    const o = f.step(players)
    if (o.length) return { out: o[0]!, steps: i }
  }
  return { out: null, steps: max }
}
/** 讓開球限制結束（480 步沒人碰）。 */
const open = (): Football => {
  const f = ready()
  for (let i = 0; i < 480; i++) f.step([])
  return f
}

describe('Football 開球', () => {
  it('凍結 60 步：之前球不動、不能踢，第 60 步之後解凍', () => {
    const f = new Football()
    expect(f.balls[0]!.frozen).toBe(true)
    const dragon = pv(1, 0.8, 0)
    expect(f.action(dragon, 'kick', LEFT)).toBe('out_of_reach')
    for (let i = 0; i < 59; i++) f.step([dragon])
    expect(f.balls[0]!.frozen).toBe(true)
    f.step([dragon])
    expect(f.balls[0]!.frozen).toBe(false)
    expect(f.action(dragon, 'kick', LEFT)).toBeNull()
  })
  it('開球階段：虎隊碰不到（球不動）、踢不到；龍隊碰到後開放', () => {
    const f = ready()
    const tiger = pv(2, 0.3, 0)
    for (let i = 0; i < 30; i++) f.step([tiger])
    expect(f.balls[0]!.x).toBe(0)
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBe('out_of_reach')
    f.step([pv(1, 0.3, 0)])
    expect(f.balls[0]!.x).toBeLessThan(0)
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBeNull()
  })
  it('龍隊用踢的碰到球也會開放給虎隊', () => {
    const f = ready()
    expect(f.action(pv(1, 0.8, 0), 'kick', LEFT)).toBeNull()
    put(f, 0, 0)
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBeNull()
  })
  it('沒人碰：凍結結束後 480 步自動開放（第 479 步還沒、第 480 步起可以）', () => {
    const f = ready()
    for (let i = 0; i < 479; i++) f.step([])
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBe('out_of_reach')
    f.step([])
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBeNull()
  })
})

describe('Football 踢球', () => {
  it('觀戰者（team 0）踢球回 no_team、帶球無效', () => {
    const f = open()
    expect(f.action(pv(0, 0.8, 0), 'kick', LEFT)).toBe('no_team')
    for (let i = 0; i < 20; i++) f.step([pv(0, 0.3, 0)])
    expect(f.balls[0]!.x).toBe(0)
  })
  it('非 kick 的動作回 wrong_sport（優先於隊伍檢查）', () => {
    const f = open()
    for (const a of ['hit', 'shoot', 'grab', 'bow']) expect(f.action(pv(1, 0.8, 0), a, 0), a).toBe('wrong_sport')
    expect(f.action(pv(0, 0.8, 0), 'hit', 0)).toBe('wrong_sport')
  })
  it('距離：1.2 公尺內踢得到，超過踢不到', () => {
    const f = open()
    expect(f.action(pv(1, 1.21, 0), 'kick', LEFT)).toBe('out_of_reach')
    expect(f.action(pv(1, 1.19, 0), 'kick', LEFT)).toBeNull()
  })
  it('高度：球心 y ≥ 1.0 踢不到', () => {
    const f = ready() // 軌跡是空的，只看球現在的位置
    put(f, 0, 0, 0, 0, 1.0)
    expect(f.action(pv(1, 0.8, 0), 'kick', LEFT)).toBe('out_of_reach')
    put(f, 0, 0, 0, 0, 0.99)
    expect(f.action(pv(1, 0.8, 0), 'kick', LEFT)).toBeNull()
  })
  it('±70° 錐形：背對球踢不到，69° 踢得到、71° 踢不到', () => {
    const f = open()
    const who = pv(1, 0.8, 0) // 球在 -x，方向 -π/2
    expect(f.action(who, 'kick', RIGHT)).toBe('out_of_reach')
    const deg = Math.PI / 180
    expect(f.action(who, 'kick', LEFT + 71 * deg)).toBe('out_of_reach')
    expect(f.action(who, 'kick', LEFT - 71 * deg)).toBe('out_of_reach')
    expect(f.action(who, 'kick', LEFT + 69 * deg)).toBeNull()
  })
  it('踢出去的球：速度 12 m/s 朝 dir、向上 2.5 m/s', () => {
    const f = open()
    expect(f.action(pv(1, 0, 0.8), 'kick', Math.PI)).toBeNull() // dir π：-z 方向
    const b = f.balls[0]!
    expect(b.vx).toBeCloseTo(0, 9)
    expect(b.vz).toBeCloseTo(-12, 9)
    expect(b.vy).toBe(2.5)
  })
  it('人站在球上（距離 0）一律踢得到，不論方向', () => {
    const f = open()
    expect(f.action(pv(1, 0, 0), 'kick', 3)).toBeNull()
  })
  it('延遲補償：球剛滾出範圍，18 步內軌跡上有踢得到的點仍踢得到，且球從那一點出發', () => {
    const f = open()
    put(f, 0, 0, -10, 0)
    const who = pv(1, 0.9, 0)
    const track: number[] = []
    for (let i = 0; i < 6; i++) {
      f.step([who])
      track.push(f.balls[0]!.x)
    }
    expect(Math.abs(f.balls[0]!.x - who.x)).toBeGreaterThan(1.2)
    const reachable = track.filter((x) => who.x - x <= 1.2)
    expect(reachable.length).toBeGreaterThan(0)
    expect(f.action(who, 'kick', LEFT)).toBeNull()
    expect(f.balls[0]!.x).toBe(reachable[reachable.length - 1])
  })
  it('延遲補償只回溯 18 步：更久以前的點不算', () => {
    const f = open()
    put(f, 0, 0, -10, 0)
    const who = pv(1, 0.9, 0)
    for (let i = 0; i < 24; i++) f.step([who])
    expect(f.action(who, 'kick', LEFT)).toBe('out_of_reach')
  })
})

describe('Football 進球', () => {
  it('進 +x 球門是虎隊（side 1）得分，進 −x 是龍隊（side 0）', () => {
    const a = open()
    put(a, 11.5, 0, 10, 0)
    expect(runUntilGoal(a).out).toMatchObject({ t: 'score', side: 1 })
    const b = open()
    put(b, -11.5, 0, -10, 0)
    expect(runUntilGoal(b).out).toMatchObject({ t: 'score', side: 0 })
  })
  it('球門外側（偏出門柱、高於橫樑）不算', () => {
    const a = open()
    put(a, 11.5, 2, 10, 0)
    expect(runUntilGoal(a, [], 120).out).toBeNull()
    const b = open()
    Object.assign(b.balls[0]!, { x: 11.5, y: 2.5, z: 0, vx: 10, vy: 0, vz: 0 })
    expect(runUntilGoal(b, [], 20).out).toBeNull()
  })
  it('by 是最後碰球的人；烏龍球（碰球的人所屬隊伍等於被進的一邊）有 own_goal 而且沒有 by', () => {
    const f = open()
    f.step([pv(1, 0.3, 0, 'dr')]) // 龍隊碰球
    put(f, -11.5, 0, -10, 0)
    expect(runUntilGoal(f).out).toEqual({ t: 'score', side: 0, by: 'dr', reason: 'goal' })
    const g = open()
    g.step([pv(1, 0.3, 0, 'dr')])
    put(g, 11.5, 0, 10, 0) // 龍隊碰的球進了龍隊自己守的 +x
    expect(runUntilGoal(g).out).toEqual({ t: 'score', side: 1, reason: 'own_goal' })
    const h = open()
    h.step([pv(2, 0.3, 0, 'ti')])
    put(h, -11.5, 0, -10, 0)
    expect(runUntilGoal(h).out).toEqual({ t: 'score', side: 0, reason: 'own_goal' })
  })
  it('最後碰球超過 600 步：沒有 by（也不算烏龍球）；600 步內仍算', () => {
    for (const [wait, want] of [
      [600, { t: 'score', side: 1, reason: 'own_goal' }],
      [601, { t: 'score', side: 1, reason: 'goal' }],
    ] as const) {
      const f = open()
      f.step([pv(1, 0.3, 0, 'dr')])
      put(f, 5, 5) // 搬到沒人的地方，等 wait 步
      for (let i = 0; i < wait - 1; i++) f.step([])
      put(f, 12.49, 0, 10, 0) // 下一步就穿過球門線
      expect(runUntilGoal(f).out, `wait ${wait}`).toEqual(want)
    }
  })
  it('進球後 120 步內不能碰；之後球回中圈凍結 60 步，然後兩隊都能碰', () => {
    const f = open()
    put(f, -11.5, 0, -10, 0)
    const { out } = runUntilGoal(f)
    expect(out).not.toBeNull()
    const near = (): PlayerView => {
      const b = f.balls[0]!
      return pv(1, b.x + 0.8, b.z)
    }
    for (let i = 1; i < GOAL_STEPS; i++) {
      expect(f.action(near(), 'kick', LEFT), `step ${i}`).toBe('out_of_reach')
      expect(f.step([near()])).toEqual([])
    }
    // 第 GOAL_STEPS 步回中圈
    expect(f.step([])).toEqual([])
    expect(f.balls[0]).toMatchObject({ x: 0, z: 0, vx: 0, vz: 0, frozen: true })
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBe('out_of_reach')
    for (let i = 0; i < 60; i++) f.step([])
    expect(f.balls[0]!.frozen).toBe(false)
    expect(f.action(pv(2, 0.8, 0), 'kick', LEFT)).toBeNull() // 虎隊也能碰（不再有開球限制）
  })
  it('帶球把球推過球門線也算進球（帶球的位移納入下一步的過線判定）', () => {
    const f = open()
    put(f, 12.45, 0)
    const ti = { ...pv(2, 12.2, 0, 'ti'), vx: 2 }
    expect(f.step([ti])).toEqual([])
    expect(f.balls[0]!.x).toBeGreaterThan(12.5)
    expect(runUntilGoal(f, [], 5).out).toEqual({ t: 'score', side: 1, by: 'ti', reason: 'goal' })
  })
  it('帶球推不穿背網：下一步球被擋回網內', () => {
    const f = open()
    put(f, 13.3, 0)
    f.step([{ ...pv(2, 13.1, 0, 'ti'), vx: 2 }])
    expect(f.balls[0]!.x).toBeGreaterThan(13.5)
    f.step([])
    expect(f.balls[0]!.x).toBeLessThanOrEqual(13.5 - R)
  })
  it('進球期間球仍在網裡滾動，不會再得分', () => {
    const f = open()
    put(f, 11.5, 0, 10, 0)
    runUntilGoal(f)
    for (let i = 0; i < 200; i++) expect(f.step([])).toEqual([])
  })
})

describe('Football 卡住重置', () => {
  it('球在場地外、超過 1200 步沒人碰：回中圈凍結', () => {
    const f = ready()
    put(f, 0, 10)
    for (let i = 0; i < STUCK_STEPS; i++) f.step([])
    expect(f.balls[0]!.z).toBe(10)
    f.step([])
    expect(f.balls[0]).toMatchObject({ x: 0, z: 0, frozen: true })
  })
  it('球在場地內再久都不重置', () => {
    const f = ready()
    put(f, 5, 0)
    for (let i = 0; i < STUCK_STEPS + 100; i++) f.step([])
    expect(f.balls[0]!.x).toBe(5)
  })
  it('有人碰到會重新計時', () => {
    const f = ready()
    put(f, 0, 10)
    for (let i = 0; i < 1000; i++) f.step([])
    f.step([pv(1, 0.3, 10)]) // 碰一下
    for (let i = 0; i < 1000; i++) f.step([])
    expect(f.balls[0]!.z).toBe(10)
  })
})

describe('共用固定資料 football-script.json', () => {
  interface Pl {
    id: string
    n: number
    x: number
    z: number
    vx: number
    vz: number
    team: number
  }
  interface Expected {
    ball: { x: number; y: number; z: number; vx: number; vy: number; vz: number; frozen: boolean }
    acks: Array<string | null>
    outcomes: Array<{ step: number; side: number; by: string | null; reason: string }>
    samples: Array<{ step: number; x: number; y: number; z: number; frozen: boolean }>
  }
  interface Case {
    name: string
    steps: number
    players: Pl[]
    script: Array<{ at: number; set?: Pl[]; action?: { n: number; action: string; dir: number } }>
    expected?: Expected
  }
  const FIXTURE = new URL('../../../../../server/tests/football-script.json', import.meta.url)
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; cases: Case[] }

  /** 重播規則寫在檔案的 _comment，Rust 照同一套做。 */
  const play = (c: Case): Expected => {
    const players = c.players.map((p) => ({ ...p }))
    const f = new Football()
    const acks: Array<string | null> = []
    const outcomes: Expected['outcomes'] = []
    const samples: Expected['samples'] = []
    for (let step = 0; step < c.steps; step++) {
      for (const s of c.script) {
        if (s.at !== step) continue
        for (const p of s.set ?? []) players[players.findIndex((q) => q.n === p.n)] = { ...p }
        if (s.action) acks.push(f.action(players.find((q) => q.n === s.action!.n)!, s.action.action, s.action.dir))
      }
      for (const p of players) {
        p.x += p.vx / 60
        p.z += p.vz / 60
      }
      for (const o of f.step(players)) if (o.t === 'score') outcomes.push({ step, side: o.side, by: o.by ?? null, reason: o.reason })
      if (step % 30 === 29) {
        const b = f.balls[0]!
        samples.push({ step, x: b.x, y: b.y, z: b.z, frozen: b.frozen })
      }
    }
    const b = f.balls[0]!
    return { ball: { x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, frozen: b.frozen }, acks, outcomes, samples }
  }

  if (process.env.UPDATE_FIXTURES === '1') {
    it('寫回預期結果', () => {
      for (const c of file.cases) c.expected = play(c)
      writeFileSync(FIXTURE, JSON.stringify(file, null, 1) + '\n')
    })
    return
  }

  const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), what).toBeLessThan(1e-6)
  it('至少 10 個案例，每個都有預期結果', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(10)
    for (const c of file.cases) expect(c.expected, c.name).toBeDefined()
  })
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = play(c)
    const want = c.expected!
    expect(r.acks).toEqual(want.acks)
    expect(r.outcomes).toEqual(want.outcomes)
    expect(r.ball.frozen).toBe(want.ball.frozen)
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) near(r.ball[k], want.ball[k], k)
    expect(r.samples.length).toBe(want.samples.length)
    r.samples.forEach((s, i) => {
      const w = want.samples[i]!
      expect(s.frozen, `step ${w.step}`).toBe(w.frozen)
      for (const k of ['x', 'y', 'z'] as const) near(s[k], w[k], `step ${w.step} ${k}`)
    })
  })
})
