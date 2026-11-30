/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BALL_DT, stepBall } from '../ball'
import { BASKETBALL, BASKETBALL_COURT } from '../courts'
import {
  BASKETBALL_BALL,
  Basketball,
  DEAD_STEPS,
  DROP_SPEED,
  ERR_BASE,
  ERR_JUMP,
  ERR_PER_M,
  ERR_STILL,
  GRAB_MAX_Y,
  GRAB_REACH,
  HOLD_MAX_STEPS,
  HOLD_Y,
  ITEM_BASKETBALL,
  PASS_H,
  PASS_V,
  PASS_Y,
  RELEASE_AHEAD,
  SHOT_Y,
  SHOT_Y_JUMP,
  STEAL_CHANCE,
  STEAL_GUARD_STEPS,
  STEAL_REACH,
  STILL_SPEED,
  STUCK_STEPS,
  TIPOFF_STEPS,
  isThree,
  shotFor,
} from './basketball'
import type { Outcome, PlayerView } from './types'

const PI = Math.PI
const DEG = PI / 180
/** 龍隊攻 −x、虎隊攻 +x（dir 與 heading 同定義：sin = x 分量、cos = z 分量）。 */
const TO_MINUS_X = -PI / 2
const TO_PLUS_X = PI / 2
const HX = BASKETBALL.hoopX
const pv = (team: number, x: number, z: number, id: string, n: number, extra: Partial<PlayerView> = {}): PlayerView => ({ id, n, x, z, vx: 0, vz: 0, team, ...extra })
/** 龍隊 a、虎隊 b、龍隊隊友 c、觀戰者 o。 */
const A = (x = 0.5, z = 0, extra: Partial<PlayerView> = {}) => pv(1, x, z, 'a', 0, extra)
const B = (x = -0.5, z = 0, extra: Partial<PlayerView> = {}) => pv(2, x, z, 'b', 1, extra)
const C = (x = 0.3, z = 0.3) => pv(1, x, z, 'c', 2)
const O = (x = 0.5, z = 0) => pv(0, x, z, 'o', 3)

/** random 依序吐出給定的數，用完回傳 0.5（沒有投籃誤差、抄球失敗）；也數被呼叫了幾次。 */
const queue = (...vals: number[]) => {
  const q = [...vals]
  const r = Object.assign(() => (r.calls++, q.length ? q.shift()! : 0.5), { calls: 0 })
  return r
}
const ball = (f: Basketball) => f.balls[0]!
/** 把球放到指定位置與速度。 */
const put = (f: Basketball, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) => Object.assign(ball(f), { x, y, z, vx, vy, vz })
const run = (f: Basketball, P: PlayerView[], k: number): Outcome[] => {
  const all: Outcome[] = []
  for (let i = 0; i < k; i++) all.push(...f.step(P))
  return all
}
/** 開賽後略過開球階段（480 步），球還在中圈。 */
const open = (f: Basketball, P: PlayerView[] = []) => run(f, P, TIPOFF_STEPS)
/** 讓 who 在球旁拿到球（球原地），再把 who 放到指定位置；回傳 who。 */
const holdAt = (f: Basketball, who: PlayerView, x: number, z: number): PlayerView => {
  put(f, who.x, 0.12, who.z)
  expect(f.action(who, 'grab', 0)).toBeNull()
  who.x = x
  who.z = z
  f.step([who])
  return who
}
const dirTo = (px: number, pz: number, hoopX: number) => Math.atan2(hoopX - px, -pz)

describe('開球', () => {
  it('開賽：球在中圈、靜止、沒人持有、沒凍結', () => {
    const f = new Basketball()
    expect(ball(f)).toMatchObject({ id: 0, x: 0, y: BASKETBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, frozen: false, holder: 0xff })
    expect(f.balls.length).toBe(1)
  })
  it('480 步內虎隊撿不到（out_of_reach），第 480 步起（action 時已跑過 480 次 step）才開放；龍隊一開始就能撿', () => {
    const f = new Basketball()
    const b = B(-0.5)
    run(f, [b], TIPOFF_STEPS - 1)
    expect(f.action(b, 'grab', 0)).toBe('out_of_reach')
    run(f, [b], 1)
    expect(f.action(b, 'grab', 0)).toBeNull()
    const g = new Basketball()
    expect(g.action(A(), 'grab', 0)).toBeNull()
  })
  it('龍隊在開球階段拿到球後階段轉為 open：球被投出去落地之後虎隊也能撿', () => {
    const f = new Basketball()
    const a = A()
    expect(f.action(a, 'grab', 0)).toBeNull()
    f.step([a])
    expect(f.action(a, 'shoot', TO_PLUS_X)).toBeNull() // 傳球
    const b = B(0.8, 0)
    run(f, [a, b], 300)
    put(f, 0.8, 0.12, 0) // 球停在腳邊
    expect(f.action(b, 'grab', 0)).toBeNull()
  })
  it('開球階段就算已過 480 步，沒人撿也不會自己回中圈（球一直在原地）', () => {
    const f = new Basketball()
    run(f, [], 2000)
    expect(ball(f)).toMatchObject({ x: 0, y: BASKETBALL_BALL.radius, z: 0 })
  })
})

describe('動作的拒絕原因', () => {
  it('非 grab／shoot 一律 wrong_sport，先於隊伍檢查', () => {
    const f = new Basketball()
    for (const act of ['kick', 'hit', 'serve', '']) {
      expect(f.action(A(), act, 0), act).toBe('wrong_sport')
      expect(f.action(O(), act, 0), `觀戰 ${act}`).toBe('wrong_sport')
    }
  })
  it('觀戰者（team 0）grab／shoot：no_team，球不動', () => {
    const f = new Basketball()
    expect(f.action(O(), 'grab', 0)).toBe('no_team')
    expect(f.action(O(), 'shoot', 0)).toBe('no_team')
    expect(ball(f).holder).toBe(0xff)
  })
  it('沒球時 shoot：no_ball；別人持球時也是', () => {
    const f = new Basketball()
    expect(f.action(A(), 'shoot', 0)).toBe('no_ball')
    expect(f.action(A(), 'grab', 0)).toBeNull()
    expect(f.action(C(), 'shoot', 0)).toBe('no_ball')
  })
})

describe('撿球', () => {
  it('水平距離剛好 1.2（含）撿得到，超過一點撿不到；高度 y < 1.6 才行（y = 1.6 不行）', () => {
    const f = new Basketball()
    open(f)
    const p = pv(1, GRAB_REACH, 0, 'a', 0)
    put(f, 0, 0.12, 0)
    expect(f.action(pv(1, GRAB_REACH + 1e-9, 0, 'a', 0), 'grab', 0)).toBe('out_of_reach')
    expect(f.action(pv(1, 0.96, 0.72, 'a', 0), 'grab', 0)).toBeNull() // √(0.96² + 0.72²) = 1.2 剛好
    const g = new Basketball()
    open(g)
    expect(g.action(p, 'grab', 0)).toBeNull()
    for (const [y, ok] of [
      [1.6 - 1e-9, true],
      [1.6, false],
      [3, false],
    ] as const) {
      const h = new Basketball()
      open(h)
      put(h, 0, y, 0)
      expect(h.action(pv(1, 0.5, 0, 'a', 0), 'grab', 0), `y = ${y}`).toBe(ok ? null : 'out_of_reach')
    }
  })
  it('撿到：球在持有者位置、高 0.9、速度同持有者，holder 是他的短編號，回報 hold 2', () => {
    const f = new Basketball()
    const a = A(0.5, 0, { vx: 2, vz: -1 })
    expect(f.action(a, 'grab', 0)).toBeNull()
    const out = f.step([a])
    expect(out).toEqual([{ t: 'hold', id: 'a', item: ITEM_BASKETBALL }])
    expect(ball(f)).toMatchObject({ x: 0.5, y: HOLD_Y, z: 0, vx: 2, vy: 0, vz: -1, holder: 0 })
  })
  it('持球者移動：球每一步跟著他的位置與速度', () => {
    const f = new Basketball()
    const a = A(0.5, 0)
    holdAt(f, a, 0.5, 0)
    a.x = 3
    a.z = -2
    a.vx = 1.5
    f.step([a])
    expect(ball(f)).toMatchObject({ x: 3, y: HOLD_Y, z: -2, vx: 1.5, holder: 0 })
  })
  it('持球者換隊：下一步放手並回報 hold 0', () => {
    const f = new Basketball(queue(0.1))
    const a = A(0.5, 0)
    holdAt(f, a, 0.5, 0)
    a.team = 2
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect(ball(f).holder).toBe(0xff) // 不再是持球者：不會出現「新隊友抄得到、新對手抄不到」
  })
  it('持球者不在 players 清單：球從最後的位置以 DROP_SPEED 往中圈滾，不回報 hold（hold 由主機清）；之後別人撿得到', () => {
    const f = new Basketball()
    const a = A(0.5, 0)
    holdAt(f, a, 2, 1)
    expect(run(f, [], 1)).toEqual([])
    const d = Math.hypot(2, 1)
    expect(ball(f)).toMatchObject({ x: 2, z: 1, holder: 0xff, vy: 0 })
    expect(ball(f).vx).toBeCloseTo((-2 / d) * DROP_SPEED, 12)
    expect(ball(f).vz).toBeCloseTo((-1 / d) * DROP_SPEED, 12)
    const b = B(2.5, 1)
    run(f, [b], 1) // 開始落下
    expect(f.action(b, 'grab', 0)).toBeNull()
  })
  it('持球達 600 步放手：第 600 次 step 回報 hold 0，球從腳邊以 2 m/s 往中圈滾；第 599 次 step 前還能投', () => {
    const f = new Basketball()
    const a = A(0.5, 0)
    holdAt(f, a, 0.5, 0) // 這一步（heldSteps 1）已算在內
    run(f, [a], HOLD_MAX_STEPS - 3)
    expect(f.action(a, 'shoot', TO_PLUS_X)).toBeNull() // 仍持有：傳球
    const g = new Basketball()
    const a2 = A(0.5, 0)
    expect(g.action(a2, 'grab', 0)).toBeNull()
    expect(run(g, [a2], HOLD_MAX_STEPS - 1)).toEqual([{ t: 'hold', id: 'a', item: ITEM_BASKETBALL }])
    expect(ball(g).holder).toBe(0)
    expect(run(g, [a2], 1)).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect(ball(g)).toMatchObject({ holder: 0xff, vx: -DROP_SPEED, vy: 0, x: 0.5, y: HOLD_Y, z: 0 })
    expect(ball(g).vz).toBeCloseTo(0, 12)
    expect(g.action(a2, 'shoot', 0)).toBe('no_ball')
  })
  it('撿到球時球當場有速度也會清掉（vy 歸零、vx／vz 換成持有者的）', () => {
    const f = new Basketball()
    open(f)
    put(f, 0.2, 0.9, 0, 5, 4, 3)
    const a = A(0.5, 0)
    expect(f.action(a, 'grab', 0)).toBeNull()
    expect(ball(f)).toMatchObject({ vx: 0, vy: 0, vz: 0, y: HOLD_Y })
  })
})

describe('放手掉球的方向', () => {
  const dropFrom = (x: number, z: number) => {
    const f = new Basketball()
    const a = A(0.5, 0)
    holdAt(f, a, x, z)
    run(f, [], 1)
    return ball(f)
  }
  it('在中圈正上方（離中心 < 1e-9）：vx = +1、vz = 0', () => {
    for (const x of [0, 5e-10]) expect(dropFrom(x, 0)).toMatchObject({ x, vx: DROP_SPEED, vy: 0, vz: 0 })
    expect(dropFrom(0, -5e-10)).toMatchObject({ vx: DROP_SPEED, vz: 0 })
  })
  it('離中心 2e-9（剛過門檻）就照一般規則朝中心：速度 = 2 乘單位向量', () => {
    const b = dropFrom(2e-9, 0)
    expect(b.vx).toBeCloseTo(-DROP_SPEED, 9)
    expect(b.vz).toBeCloseTo(0, 9)
  })
  it('任意位置：速度大小 2、方向指向 (0, 0)', () => {
    for (const [x, z] of [
      [3, 4],
      [-6, 2.5],
      [0, 7],
    ] as const) {
      const b = dropFrom(x, z)
      expect(Math.hypot(b.vx, b.vz)).toBeCloseTo(DROP_SPEED, 12)
      expect(b.vx * z - b.vz * x).toBeCloseTo(0, 9) // 與位置向量平行
      expect(b.vx * x + b.vz * z).toBeLessThan(0) // 朝中心
    }
  })
})

describe('抄球', () => {
  const setup = (random = queue()) => {
    const f = new Basketball(random)
    const a = A(0.25, 0)
    const b = B(0.75, 0)
    const c = C(0.25, 0.5)
    expect(f.action(a, 'grab', 0)).toBeNull()
    f.step([a, b, c])
    return { f, a, b, c, P: [a, b, c], random }
  }
  it('機率：random < 0.4 成功（0.4 本身失敗），失敗回 missed', () => {
    for (const [r, ok] of [
      [0.5, false],
      [0.4, false],
      [0.39999999, true],
      [0, true],
    ] as const) {
      const { f, b } = setup(queue(r))
      expect(f.action(b, 'grab', 0), `r = ${r}`).toBe(ok ? null : 'missed')
    }
    expect(STEAL_CHANCE).toBe(0.4)
  })
  it('成功：回報被抄者 hold 0、抄球者 hold 2（依此順序，在下一次 step）；球換到抄球者身上', () => {
    const { f, b, P } = setup(queue(0.1))
    expect(f.action(b, 'grab', 0)).toBeNull()
    expect(f.step(P)).toEqual([
      { t: 'hold', id: 'a', item: 0 },
      { t: 'hold', id: 'b', item: ITEM_BASKETBALL },
    ])
    expect(ball(f)).toMatchObject({ x: 0.75, y: HOLD_Y, holder: 1 })
  })
  it('距離：持球者（球）剛好 1.0 抄得到，超過一點 out_of_reach，而且不消耗亂數', () => {
    const r = queue(0.1)
    const { f, a } = setup(r)
    expect(STEAL_REACH).toBe(1)
    expect(f.action(pv(2, a.x + 1 + 1e-9, 0, 'b', 1), 'grab', 0)).toBe('out_of_reach')
    expect(r.calls).toBe(0)
    expect(f.action(pv(2, a.x + 1, 0, 'b', 1), 'grab', 0)).toBeNull()
    expect(r.calls).toBe(1)
  })
  it('隊友與自己：out_of_reach，不消耗亂數', () => {
    const r = queue(0.1)
    const { f, a, c } = setup(r)
    expect(f.action(c, 'grab', 0)).toBe('out_of_reach')
    expect(f.action(a, 'grab', 0)).toBe('out_of_reach')
    expect(r.calls).toBe(0)
  })
  it('警戒 90 步：抄到球的人在 action 後的第 89 次 step 之前都不會被抄（missed、不消耗亂數），第 90 次起才抄得到', () => {
    const r = queue()
    const { f, a, b, P } = setup(r)
    r.calls = 0
    const steal = (who: PlayerView, v: number) => {
      const q = f as unknown as { random: () => number }
      q.random = queue(v)
      return f.action(who, 'grab', 0)
    }
    expect(steal(b, 0.1)).toBeNull()
    expect(STEAL_GUARD_STEPS).toBe(90)
    run(f, P, STEAL_GUARD_STEPS - 1)
    const spy = queue(0.1)
    ;(f as unknown as { random: () => number }).random = spy
    expect(f.action(a, 'grab', 0)).toBe('missed')
    expect(spy.calls).toBe(0)
    run(f, P, 1)
    expect(f.action(a, 'grab', 0)).toBeNull()
    expect(spy.calls).toBe(1)
  })
  it('警戒只屬於「抄到球」的人：抄到後投出去、對方撿起落在地上的球，撿球的人馬上又能被抄（不留舊警戒）', () => {
    const r = queue(0.1)
    const { f, a, b, P } = setup(r)
    expect(f.action(b, 'grab', 0)).toBeNull() // b 抄到，警戒 90
    f.step(P)
    expect(f.action(b, 'shoot', TO_PLUS_X)).toBeNull() // 傳球出去
    f.step(P)
    put(f, a.x, 0.5, a.z) // 球掉在 a 腳邊
    expect(f.action(a, 'grab', 0)).toBeNull() // 撿球（不是抄）
    f.step(P)
    b.x = a.x + 0.5
    ;(f as unknown as { random: () => number }).random = queue(0.1)
    expect(f.action(b, 'grab', 0)).toBeNull() // 馬上被抄走
  })
  it('抄球不看開球階段與高度：球在持有者手上（0.9）', () => {
    const { f, b } = setup(queue(0.1))
    expect(ball(f).y).toBe(HOLD_Y)
    expect(f.action(b, 'grab', 0)).toBeNull()
  })
})

describe('shotFor 與 isThree', () => {
  it('固定值（鎖住算式）', () => {
    const a = shotFor(5, SHOT_Y)
    expect(a.h).toBeCloseTo(4.311440857165791, 12)
    expect(a.v).toBeCloseTo(6.862069658637982, 12)
    const b = shotFor(8, SHOT_Y)
    expect(b.h).toBeCloseTo(6.073870849800365, 12)
    expect(b.v).toBeCloseTo(7.672027111526653, 12)
  })
  it('垂直初速恰好讓最高點是 3.5 + 0.2d（不計阻力）', () => {
    for (const [d, y] of [
      [3, 2.1],
      [8, 2.5],
    ] as const) {
      const s = shotFor(d, y)
      expect(y + (s.v * s.v) / (2 * BASKETBALL_BALL.gravity)).toBeCloseTo(3.5 + 0.2 * d, 12)
    }
  })
  /** 從離框 d、高度 y 以 shotFor 的初速出手：是否由上往下穿過 +x 的籃框。 */
  const scores = (d: number, y: number, ang = 0) => {
    const s = shotFor(d, y)
    const ux = -Math.cos(ang)
    const uz = Math.sin(ang)
    const b = { x: HX + ux * d, y, z: uz * d, vx: -ux * s.h, vy: s.v, vz: -uz * s.h }
    for (let i = 0; i < 300; i++) if (stepBall(b, BALL_DT, BASKETBALL_BALL, BASKETBALL_COURT).ringDown === 0) return true
    return false
  }
  it('零誤差：離框 0.5～14 公尺（每 0.25）、兩種出手高度、正對與偏離球場軸線 0.5／1.0／1.4 rad，全部進（站位在場內：|z| ≤ 11.8）', () => {
    const missed: string[] = []
    for (const y of [SHOT_Y, SHOT_Y_JUMP])
      for (const ang of [0, 0.5, 1.0, 1.4])
        for (let d = 0.5; d <= 14; d += 0.25) if (d * Math.sin(ang) <= 11.8 && !scores(d, y, ang)) missed.push(`y${y} ang${ang} d${d}`)
    expect(missed).toEqual([])
  })
  it('isThree：|z| > 6.6 或離框中心 > 6.75；剛好等於不算；左右對稱、兩個籃框對稱', () => {
    for (const s of [1, -1]) {
      const hx = s * HX
      expect(isThree(hx - s * 6.75, 0, hx), `弧上 ${s}`).toBe(false)
      expect(isThree(hx - s * 6.7500001, 0, hx), `弧外 ${s}`).toBe(true)
      expect(isThree(hx - s, 6.6, hx), `邊線 ${s}`).toBe(false)
      expect(isThree(hx - s, -6.6, hx), `邊線 ${s}`).toBe(false)
      expect(isThree(hx - s, 6.6000001, hx), `角落 ${s}`).toBe(true)
      expect(isThree(hx - s, -6.6000001, hx), `角落 ${s}`).toBe(true)
      expect(isThree(hx, 0, hx)).toBe(false)
    }
    // 只有角落條件成立（離框中心不到 6.75 但 |z| > 6.6）
    expect(Math.hypot(1, 6.65)).toBeLessThan(6.75)
    expect(isThree(-HX + 1, 6.65, -HX)).toBe(true)
    // 籃框後方（超出底線的一側）離中心近就不算
    expect(isThree(-HX - 1, 0, -HX)).toBe(false)
  })
  it('isThree：底角（往場中不到弧與直線的交點）只看 |z|，不看弧', () => {
    for (const s of [1, -1]) {
      const hx = s * HX
      // 底線附近：離框 > 6.75 但在 |z| = 6.6 的直線內，是兩分
      expect(Math.hypot(14 - HX, 6.59)).toBeGreaterThan(6.75)
      expect(isThree(s * 14, 6.59, hx), `底角 ${s}`).toBe(false)
      expect(isThree(s * 14, -6.59, hx), `底角 ${s}`).toBe(false)
      // 交點往場中一點：照弧判斷
      const at = Math.sqrt(6.75 * 6.75 - 6.6 * 6.6)
      expect(isThree(hx - s * (at + 0.1), 6.59, hx), `交點外 ${s}`).toBe(true)
    }
  })
  it('常數：三分線與籃框座標', () => {
    expect(BASKETBALL).toMatchObject({ hoopX: 12.425, hoopY: 3.05, threeR: 6.75, threeZ: 6.6 })
  })
})

describe('投籃與傳球', () => {
  /** 龍隊 a 拿球、傳到 (x, z) 站好（不動），回傳 a；球在他腳邊持有。 */
  const setup = (x: number, z: number, extra: Partial<PlayerView> = {}, random = queue()) => {
    const f = new Basketball(random)
    const a = A(0.5, 0, extra)
    holdAt(f, a, x, z)
    return { f, a, random }
  }
  it('投籃的錐形（角度從出手點看籃框，出手點在前方 0.3：站在離框 8 公尺時臨界約在面向偏 57°）：55° 是投籃、59° 是傳球；兩側對稱', () => {
    for (const sign of [1, -1]) {
      const inside = setup(-8, 0)
      const base = TO_MINUS_X
      expect(inside.f.action(inside.a, 'shoot', base + sign * 55 * DEG)).toBeNull()
      expect(ball(inside.f).y).toBe(SHOT_Y)
      const outside = setup(-8, 0)
      expect(outside.f.action(outside.a, 'shoot', base + sign * 59 * DEG)).toBeNull()
      expect(ball(outside.f).y).toBe(PASS_Y)
    }
  })
  it('錐形邊界的 cos：臨界角附近（±1e-9 rad）分得出投籃與傳球', () => {
    // 以球員位置 (px, 0) 與方向 dir 算出實際出手點，再用同樣的式子算 cos，找到剛好跨過 0.5 的 dir
    const px = -8
    const cosAt = (dir: number) => {
      const fx = Math.sin(dir)
      const fz = Math.cos(dir)
      const x = px + fx * RELEASE_AHEAD
      const z = fz * RELEASE_AHEAD
      const tx = -HX - x
      const tz = -z
      return (fx * tx + fz * tz) / Math.sqrt(tx * tx + tz * tz)
    }
    let lo = TO_MINUS_X // cos ≈ 1
    let hi = TO_MINUS_X + 90 * DEG // cos ≈ 0
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2
      if (cosAt(mid) >= 0.5) lo = mid
      else hi = mid
    }
    for (const [dir, isShot] of [
      [lo, true],
      [hi, false],
    ] as const) {
      const { f, a } = setup(px, 0)
      expect(f.action(a, 'shoot', dir)).toBeNull()
      expect(ball(f).y, `dir ${dir}`).toBe(isShot ? SHOT_Y : PASS_Y)
    }
  })
  it('虎隊攻 +x：面向 +x 是投籃，面向 −x（自家籃框）是傳球；龍隊相反', () => {
    const f = new Basketball()
    const b = B(0.5, 0)
    open(f, [b])
    put(f, 0.5, 0.12, 0)
    expect(f.action(b, 'grab', 0)).toBeNull()
    b.x = 8
    f.step([b])
    expect(f.action(b, 'shoot', TO_PLUS_X)).toBeNull()
    expect(ball(f).y).toBe(SHOT_Y)
    const g = new Basketball()
    const b2 = B(0.5, 0)
    open(g, [b2])
    put(g, 0.5, 0.12, 0)
    expect(g.action(b2, 'grab', 0)).toBeNull()
    b2.x = 8
    g.step([b2])
    expect(g.action(b2, 'shoot', TO_MINUS_X)).toBeNull()
    expect(ball(g).y).toBe(PASS_Y)
    const { f: h, a } = setup(-8, 0)
    expect(h.action(a, 'shoot', TO_PLUS_X)).toBeNull()
    expect(ball(h).y).toBe(PASS_Y)
  })
  it('傳球：出手點在前方 0.3、高 1.2，速度 (9 水平, 2 垂直) 沿 dir；不留投籃者；shooter 一律清掉', () => {
    const { f, a } = setup(-3, 2)
    const dir = 0.7 // 朝 +x 偏 +z：背對 −x 的籃框
    expect(f.action(a, 'shoot', dir)).toBeNull()
    const fx = Math.sin(dir)
    const fz = Math.cos(dir)
    expect(ball(f).x).toBeCloseTo(-3 + fx * RELEASE_AHEAD, 12)
    expect(ball(f).z).toBeCloseTo(2 + fz * RELEASE_AHEAD, 12)
    expect(ball(f).y).toBe(PASS_Y)
    expect(ball(f).vx).toBeCloseTo(fx * PASS_H, 12)
    expect(ball(f).vz).toBeCloseTo(fz * PASS_H, 12)
    expect(ball(f).vy).toBe(PASS_V)
    expect(ball(f).holder).toBe(0xff)
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect((f as unknown as { shooter: unknown }).shooter).toBeNull()
  })
  it('傳球不消耗亂數；投籃剛好消耗 4 次（先方向 2 次、再力道 2 次）', () => {
    const p = setup(-8, 0, {}, queue())
    p.f.action(p.a, 'shoot', TO_PLUS_X)
    expect(p.random.calls).toBe(0)
    const s = setup(-8, 0, {}, queue())
    s.f.action(s.a, 'shoot', TO_MINUS_X)
    expect(s.random.calls).toBe(4)
  })
  it('零誤差的投籃：初速 = shotFor(離籃框中心的水平距離, 高度)，朝向籃框中心；跳投高度 2.5', () => {
    for (const jumped of [false, true]) {
      const { f, a } = setup(-8, 0, { jumped })
      expect(f.action(a, 'shoot', TO_MINUS_X)).toBeNull()
      const y = jumped ? SHOT_Y_JUMP : SHOT_Y
      const d = -HX - (-8 - RELEASE_AHEAD)
      const s = shotFor(-d, y)
      expect(ball(f).y).toBe(y)
      expect(ball(f).x).toBeCloseTo(-8 - RELEASE_AHEAD, 12)
      expect(ball(f).vx).toBeCloseTo(-s.h, 9)
      expect(ball(f).vy).toBeCloseTo(s.v, 9)
      expect(ball(f).vz).toBeCloseTo(0, 12)
    }
  })
  it('投籃誤差的標準差：站著 ×0.7、跳投 ×0.85、移動 ×1；方向偏差由 ERR_BASE + ERR_PER_M × d 決定', () => {
    // random 吐 (0.9, 0.9)：兩個亂數的和減 1 = 0.8，乘 √6 = 1.9596 倍標準差；力道偏差先給 0.5, 0.5 = 0
    const turnOf = (extra: Partial<PlayerView>) => {
      const { f, a } = setup(-6, 0, extra, queue(0.9, 0.9, 0.5, 0.5))
      expect(f.action(a, 'shoot', TO_MINUS_X)).toBeNull()
      return Math.atan2(ball(f).vz, -ball(f).vx) // 偏離正前方的角度（vz 為正：往 +z 偏）
    }
    const d = -HX - (-6 - RELEASE_AHEAD)
    const sigma = ERR_BASE + ERR_PER_M * -d
    const full = 0.8 * Math.sqrt(6) * sigma
    const moving = turnOf({ vx: -1 })
    const still = turnOf({})
    const jumped = turnOf({ vx: -1, jumped: true })
    const stillJumped = turnOf({ jumped: true })
    expect(Math.abs(moving)).toBeCloseTo(Math.abs(full), 3)
    expect(still / moving).toBeCloseTo(ERR_STILL, 3)
    expect(jumped / moving).toBeCloseTo(ERR_JUMP, 3)
    expect(stillJumped / moving).toBeCloseTo(ERR_STILL * ERR_JUMP, 3)
    expect(STILL_SPEED).toBe(0.1)
    // 速度剛好 0.1 算移動、略小於 0.1 算站著
    expect(turnOf({ vx: -0.1 }) / moving).toBeCloseTo(1, 3)
    expect(turnOf({ vx: -0.0999 }) / moving).toBeCloseTo(ERR_STILL, 3)
  })
  it('力道誤差：random (0.5, 0.5, 0.9, 0.9) → 初速 × (1 + 0.8√6σ)，水平與垂直同比例', () => {
    const base = setup(-6, 0)
    base.f.action(base.a, 'shoot', TO_MINUS_X)
    const strong = setup(-6, 0, {}, queue(0.5, 0.5, 0.9, 0.9))
    strong.f.action(strong.a, 'shoot', TO_MINUS_X)
    const d = -HX - (-6 - RELEASE_AHEAD)
    const sigma = (ERR_BASE + ERR_PER_M * -d) * ERR_STILL
    const k = 1 + 0.8 * Math.sqrt(6) * sigma
    expect(ball(strong.f).vy / ball(base.f).vy).toBeCloseTo(k, 9)
    expect(ball(strong.f).vx / ball(base.f).vx).toBeCloseTo(k, 9)
  })
  it('出手時回報投籃者 hold 0（在下一次 step）', () => {
    const { f, a } = setup(-8, 0)
    f.action(a, 'shoot', TO_MINUS_X)
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: 0 }])
  })
})

describe('籃框正下方出手（SHOT_MIN_D）', () => {
  it('離框心 0.5 公尺出手：出手點沿同一條線退到離框心 0.8 公尺，零誤差進籃', () => {
    for (const [team, hx] of [
      [1, -HX],
      [2, HX],
    ] as const) {
      const f = new Basketball(queue())
      const who = pv(team, 0.5, 0, 'a', 0)
      if (team === 2) open(f, [who])
      const px = hx + (team === 1 ? 0.5 : -0.5)
      holdAt(f, who, px, 0)
      expect(f.action(who, 'shoot', team === 1 ? TO_MINUS_X : TO_PLUS_X)).toBeNull()
      expect(Math.abs(ball(f).x - hx)).toBeCloseTo(0.8, 12)
      expect(ball(f).z).toBeCloseTo(0, 12)
      let got: Outcome | undefined
      for (let i = 0; i < 300 && !got; i++) got = f.step([who]).find((o) => o.t === 'score')
      expect(got).toEqual({ t: 'score', side: team - 1, by: 'a', reason: 'basket2', points: 2 })
    }
  })
  it('剛好 0.8 公尺：不退；0.79 公尺：退到 0.8', () => {
    for (const [px, want] of [
      [-HX + 0.8 + 0.3, -HX + 0.8], // 出手點離框心剛好 0.8
      [-HX + 0.79 + 0.3, -HX + 0.8],
    ] as const) {
      const f = new Basketball(queue())
      const who = pv(1, 0.5, 0, 'a', 0)
      holdAt(f, who, px, 0)
      f.action(who, 'shoot', TO_MINUS_X)
      expect(ball(f).x).toBeCloseTo(want, 9)
    }
  })
})

describe('得分與死球', () => {
  /** 龍隊 a 從 (x, z) 零誤差投向 −x 的籃框，回傳得分的步數與 f。 */
  const makeShot = (team: 1 | 2, x: number, z: number, extra: Partial<PlayerView> = {}) => {
    const f = new Basketball(queue())
    const who = pv(team, 0.5, 0, 'a', 0, extra)
    if (team === 2) open(f, [who])
    holdAt(f, who, x, z)
    const hoopX = team === 1 ? -HX : HX
    expect(f.action(who, 'shoot', dirTo(x, z, hoopX))).toBeNull()
    return { f, who }
  }
  const untilScore = (f: Basketball, P: PlayerView[], max = 300) => {
    for (let i = 1; i <= max; i++) {
      const o = f.step(P).filter((x) => x.t === 'score')
      if (o.length) return { out: o, steps: i }
    }
    return { out: [], steps: max }
  }
  it('龍隊投進 −x 籃框：兩分與三分，side 0、by、reason', () => {
    const two = makeShot(1, -8, 0)
    expect(untilScore(two.f, [two.who]).out).toEqual([{ t: 'score', side: 0, by: 'a', reason: 'basket2', points: 2 }])
    const three = makeShot(1, -3, 0)
    expect(untilScore(three.f, [three.who]).out).toEqual([{ t: 'score', side: 0, by: 'a', reason: 'basket3', points: 3 }])
  })
  it('虎隊投進 +x 籃框：兩分與三分，side 1', () => {
    const two = makeShot(2, 8, 0)
    expect(untilScore(two.f, [two.who]).out).toEqual([{ t: 'score', side: 1, by: 'a', reason: 'basket2', points: 2 }])
    const three = makeShot(2, 3, 0)
    expect(untilScore(three.f, [three.who]).out).toEqual([{ t: 'score', side: 1, by: 'a', reason: 'basket3', points: 3 }])
  })
  it('三分判斷用的是出手時球員的位置（不是出手點）：站在弧內一點、面向外投出去仍是兩分', () => {
    // 球員在弧內 0.1 公尺（離籃框中心 6.65），出手點在前方 0.3 公尺
    const { f, who } = makeShot(1, -HX + 6.65, 0)
    expect(untilScore(f, [who]).out).toEqual([{ t: 'score', side: 0, by: 'a', reason: 'basket2', points: 2 }])
    const g = makeShot(1, -HX + 6.85, 0)
    expect(untilScore(g.f, [g.who]).out).toEqual([{ t: 'score', side: 0, by: 'a', reason: 'basket3', points: 3 }])
  })
  it('角落三分：|z| > 6.6 即使離框中心不到 6.75 也是三分', () => {
    const { f, who } = makeShot(1, -HX + 1, 6.65)
    expect(untilScore(f, [who]).out).toEqual([{ t: 'score', side: 0, by: 'a', reason: 'basket3', points: 3 }])
  })
  it('進籃後是死球：grab 回 out_of_reach；DEAD_STEPS 步後球回中圈、靜止、沒人持有；不再開球階段，虎隊馬上撿得到', () => {
    const { f, who } = makeShot(1, -8, 0)
    const { steps } = untilScore(f, [who])
    expect(steps).toBeGreaterThan(30)
    const b = B(-HX, 0)
    expect(f.action(b, 'grab', 0)).toBe('out_of_reach')
    run(f, [who, b], DEAD_STEPS - 1)
    expect(f.action(b, 'grab', 0)).toBe('out_of_reach') // 得分那一步之後的第 149 次 step
    run(f, [who, b], 1) // 第 150 次：回中圈
    expect(ball(f)).toMatchObject({ x: 0, y: BASKETBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, holder: 0xff })
    expect(f.action(pv(2, 0.5, 0, 'b', 1), 'grab', 0)).toBeNull()
  })
  it('死球期間不會再得分（球再穿過籃框也不重算）', () => {
    const { f, who } = makeShot(1, -8, 0)
    untilScore(f, [who])
    put(f, -HX, 4, 0, 0, -3, 0)
    expect(run(f, [who], 60).filter((o) => o.t === 'score')).toEqual([])
  })
  it('穿過對方（虎隊攻）的籃框：龍隊投手的球落進 +x 籃框不算分，但球照樣成為死球、回中圈', () => {
    const { f, who } = makeShot(1, -8, 0)
    put(f, HX, 4, 0, 0, -3, 0) // 把飛行中的球搬到 +x 籃框正上方往下掉
    const out = run(f, [who], 40)
    expect(out.filter((o) => o.t === 'score')).toEqual([])
    expect(f.action(B(HX, 0), 'grab', 0)).toBe('out_of_reach') // 死球
    run(f, [who], DEAD_STEPS)
    expect(ball(f)).toMatchObject({ x: 0, z: 0, holder: 0xff })
  })
  it('穿過自己要攻的框但出手的是對方隊員（球被虎隊投出）：不算龍隊的分', () => {
    const { f, who } = makeShot(2, 8, 0)
    put(f, -HX, 4, 0, 0, -3, 0) // 虎隊的球落進 −x 框
    expect(run(f, [who], 40).filter((o) => o.t === 'score')).toEqual([])
    expect(f.action(B(0, 0), 'grab', 0)).toBe('out_of_reach')
  })
  it('沒有投籃者（傳球、被撿起來又放出去的球）穿過籃框：不算分，也是死球', () => {
    const f = new Basketball(queue())
    const a = A(-HX + 3, 0)
    holdAt(f, a, -HX + 3, 0)
    expect(f.action(a, 'shoot', TO_PLUS_X)).toBeNull() // 傳球：shooter = null
    put(f, -HX, 4, 0, 0, -3, 0)
    expect(run(f, [a], 40).filter((o) => o.t === 'score')).toEqual([])
    expect(f.action(pv(1, -HX, 0, 'c', 2), 'grab', 0)).toBe('out_of_reach')
    run(f, [a], DEAD_STEPS)
    expect(ball(f)).toMatchObject({ x: 0, z: 0 })
  })
  it('撿起球會清掉投籃者（內部狀態）', () => {
    const { f, who } = makeShot(1, -8, 0)
    expect((f as unknown as { shooter: { id: string } | null }).shooter?.id).toBe('a')
    f.step([who])
    put(f, who.x, 0.5, who.z)
    expect(f.action(C(who.x, who.z), 'grab', 0)).toBeNull()
    expect((f as unknown as { shooter: unknown }).shooter).toBeNull()
  })
  it('剛出手的球在 2.1 公尺高：隊友站在旁邊撿不到（高度 ≥ 1.6）', () => {
    const { f, who } = makeShot(1, -8, 0)
    expect(f.action(C(who.x - 0.2, who.z), 'grab', 0)).toBe('out_of_reach')
  })
  it('投進籃框的步數與出手後的飛行時間：離框 8 公尺零誤差 63 步左右（出手到進籃）', () => {
    const { f, who } = makeShot(1, -8, 0)
    const { steps } = untilScore(f, [who])
    expect(steps).toBeGreaterThan(55)
    expect(steps).toBeLessThan(75)
  })
})

describe('卡住的球', () => {
  it('球連續 300 步高於 1.6 公尺（落在籃板頂上）：第 300 步回中圈、靜止、沒人持有；第 299 步還在', () => {
    const f = new Basketball()
    put(f, 12.8, 4.145, 0) // 停在籃板頂
    expect(run(f, [], STUCK_STEPS - 1)).toEqual([])
    expect(ball(f).y).toBeGreaterThan(GRAB_MAX_Y)
    expect(ball(f).x).toBeCloseTo(12.8, 2)
    run(f, [], 1)
    expect(ball(f)).toMatchObject({ x: 0, y: BASKETBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, holder: 0xff })
  })
  it('中途掉到 1.6 以下就重新計時', () => {
    const f = new Basketball()
    put(f, 12.8, 4.145, 0)
    run(f, [], STUCK_STEPS - 10)
    put(f, 12, 1, 0, 0, 0, 0)
    run(f, [], 20)
    expect(ball(f).x).toBeGreaterThan(11)
    put(f, 12.8, 4.145, 0)
    run(f, [], STUCK_STEPS - 1)
    expect(ball(f).x).toBeGreaterThan(11)
  })
  it('回到中圈後階段是 open：虎隊馬上能撿（不再有開球限制）', () => {
    const f = new Basketball()
    put(f, 12.8, 4.145, 0)
    run(f, [], STUCK_STEPS)
    expect(f.action(B(0.5, 0), 'grab', 0)).toBeNull()
  })
  it('持球期間不計卡住的步數', () => {
    const f = new Basketball()
    const a = A(0.5, 0)
    expect(f.action(a, 'grab', 0)).toBeNull()
    run(f, [a], 500)
    expect(ball(f).holder).toBe(0)
  })
})

describe('共用固定資料 basketball-script.json', () => {
  interface Pl {
    id: string
    n: number
    x: number
    z: number
    vx: number
    vz: number
    team: number
    jumped?: boolean
  }
  type Result = { step: number } & ({ t: 'score'; side: number; by: string | null; reason: string; points: number } | { t: 'hold'; id: string; item: number })
  interface Expected {
    ball: { x: number; y: number; z: number; vx: number; vy: number; vz: number; frozen: boolean; holder: number }
    acks: Array<string | null>
    outcomes: Result[]
    samples: Array<{ step: number; x: number; y: number; z: number; holder: number }>
  }
  interface Case {
    name: string
    steps: number
    players: Pl[]
    script: Array<{ at: number; set?: Pl[]; remove?: number[]; action?: { n: number; action: string; dir: number; rand?: number[] } }>
    expected?: Expected
  }
  const FIXTURE = new URL('../../../../../server/tests/basketball-script.json', import.meta.url)
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; cases: Case[] }

  /** 重播規則寫在檔案的 _comment，Rust 照同一套做。 */
  const play = (c: Case): Expected => {
    let players = c.players.map((p) => ({ ...p }))
    const q: number[] = []
    const f = new Basketball(() => (q.length ? q.shift()! : 0.5))
    const acks: Array<string | null> = []
    const outcomes: Result[] = []
    const samples: Expected['samples'] = []
    for (let step = 0; step < c.steps; step++) {
      for (const s of c.script) {
        if (s.at !== step) continue
        if (s.remove) players = players.filter((p) => !s.remove!.includes(p.n))
        for (const p of s.set ?? []) {
          const i = players.findIndex((o) => o.n === p.n)
          if (i < 0) players.push({ ...p })
          else players[i] = { ...p }
        }
        if (s.action) {
          q.length = 0
          q.push(...(s.action.rand ?? []))
          acks.push(f.action(players.find((o) => o.n === s.action!.n)!, s.action.action, s.action.dir))
        }
      }
      for (const p of players) {
        p.x += p.vx / 60
        p.z += p.vz / 60
      }
      for (const o of f.step(players)) {
        if (o.t !== 'hold' && o.t !== 'score') continue
        outcomes.push(o.t === 'hold' ? { step, t: 'hold', id: o.id, item: o.item } : { step, t: 'score', side: o.side, by: o.by ?? null, reason: o.reason, points: o.points ?? 1 })
      }
      if (step % 30 === 29) {
        const b = f.balls[0]!
        samples.push({ step, x: b.x, y: b.y, z: b.z, holder: b.holder })
      }
    }
    const b = f.balls[0]!
    return { ball: { x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, frozen: b.frozen, holder: b.holder }, acks, outcomes, samples }
  }

  if (process.env.UPDATE_FIXTURES === '1') {
    it('寫回預期結果', () => {
      for (const c of file.cases) c.expected = play(c)
      writeFileSync(FIXTURE, JSON.stringify(file, null, 1) + '\n')
    })
    return
  }

  const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), what).toBeLessThan(1e-6)
  it('至少 25 個案例，每個都有預期結果', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(25)
    for (const c of file.cases) expect(c.expected, c.name).toBeDefined()
  })
  it('涵蓋的結果種類：hold 0 與 2、兩隊的兩分與三分、拒絕原因、rand、jumped、remove', () => {
    const all = file.cases.flatMap((c) => c.expected!.outcomes)
    expect(new Set(all.filter((o) => o.t === 'hold').map((o) => (o as { item: number }).item))).toEqual(new Set([0, ITEM_BASKETBALL]))
    const scores = all.filter((o): o is Extract<Result, { t: 'score' }> => o.t === 'score')
    expect(new Set(scores.map((o) => `${o.side}:${o.reason}`))).toEqual(new Set(['0:basket2', '0:basket3', '1:basket2', '1:basket3']))
    expect(scores.every((o) => o.by !== null)).toBe(true)
    expect(scores.every((o) => o.points === (o.reason === 'basket3' ? 3 : 2))).toBe(true)
    const acks = new Set(file.cases.flatMap((c) => c.expected!.acks))
    for (const r of ['no_team', 'wrong_sport', 'no_ball', 'out_of_reach', 'missed']) expect(acks.has(r), r).toBe(true)
    expect(file.cases.some((c) => c.script.some((s) => s.action?.rand?.length))).toBe(true)
    expect(file.cases.some((c) => c.players.some((p) => p.jumped))).toBe(false) // jumped 由 script 的 set 給
    expect(file.cases.some((c) => c.script.some((s) => s.set?.some((p) => p.jumped)))).toBe(true)
    expect(file.cases.some((c) => c.script.some((s) => s.remove))).toBe(true)
  })
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = play(c)
    const want = c.expected!
    expect(r.acks).toEqual(want.acks)
    expect(r.outcomes).toEqual(want.outcomes)
    expect(r.ball.frozen).toBe(want.ball.frozen)
    expect(r.ball.holder).toBe(want.ball.holder)
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) near(r.ball[k], want.ball[k], k)
    expect(r.samples.length).toBe(want.samples.length)
    r.samples.forEach((s, i) => {
      const w = want.samples[i]!
      expect(s.holder, `step ${w.step}`).toBe(w.holder)
      for (const k of ['x', 'y', 'z'] as const) near(s[k], w[k], `step ${w.step} ${k}`)
    })
  })
})
