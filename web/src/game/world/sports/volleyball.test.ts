/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { VOLLEYBALL, VOLLEYBALL_COURT } from '../courts'
import {
  AIM_CONE_COS,
  AIM_PULL,
  BUMP_Y,
  DEAD_STEPS,
  HIT_MAX_Y,
  HIT_MAX_Y_JUMP,
  HIT_MIN_Y,
  HIT_REACH,
  MAX_TOUCHES,
  PASS_COS,
  REHIT_GRACE_STEPS,
  SERVE_OPEN_STEPS,
  SPIKE_D,
  SPIKE_Y,
  TRAIL_STEPS,
  VOLLEYBALL_BALL,
  Volleyball,
  shotSpeed,
  type ShotKind,
} from './volleyball'
import type { Outcome, PlayerView } from './types'

const PI = Math.PI
const RIGHT = PI / 2 // +x
const LEFT = -PI / 2 // -x
const DEG = PI / 180
const pv = (team: number, x: number, z: number, id: string, n: number, jumped?: boolean): PlayerView => ({ id, n, x, z, vx: 0, vz: 0, team, ...(jumped === undefined ? {} : { jumped }) })
/** 龍隊（+x）發球員與虎隊（−x）接球員。 */
const A = (x = 8.3, z = 0) => pv(1, x, z, 'a', 0)
const B = (x = -8.3, z = 0) => pv(2, x, z, 'b', 1)
const ball = (f: Volleyball) => f.balls[0]!
/** 把球放到指定的位置與速度（球不再凍結）。 */
const put = (f: Volleyball, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) => Object.assign(ball(f), { x, y, z, vx, vy, vz, frozen: false })
/** 往前走 k 步，回傳這段時間的所有結果。 */
const run = (f: Volleyball, P: PlayerView[], k: number): Outcome[] => {
  const all: Outcome[] = []
  for (let i = 0; i < k; i++) all.push(...f.step(P))
  return all
}
/** 往前走直到出現得分。 */
const untilScore = (f: Volleyball, P: PlayerView[], max = 600): { out: Outcome | null; steps: number } => {
  for (let i = 1; i <= max; i++) {
    const o = f.step(P).find((x) => x.t === 'score')
    if (o) return { out: o, steps: i }
  }
  return { out: null, steps: max }
}
/** 龍隊 a 發球（dir 朝 −x），球進入 rally。 */
const serve = (f: Volleyball, a: PlayerView = A(), dir = LEFT) => expect(f.action(a, 'hit', dir)).toBeNull()
const speedOf = (b: { vx: number; vy: number; vz: number }) => ({ h: Math.hypot(b.vx, b.vz), v: b.vy })
/** 從高度 y 出手、最高點 apex、名義水平 dist 公尺的初速：與 volleyball.ts 的 arc() 同一個式子，但獨立寫一遍。 */
const arcRef = (y: number, apex: number, dist: number) => {
  const g = VOLLEYBALL_BALL.gravity
  const v = Math.sqrt(2 * g * (apex - y))
  return { h: dist / (v / g + Math.sqrt((2 * apex) / g)), v }
}

describe('開賽與動作的拒絕原因', () => {
  it('開賽：球懸在龍隊發球位 (8.5, 2.2, 0)、凍結、沒人持有；一直不動直到有人發球', () => {
    const f = new Volleyball()
    expect(ball(f)).toMatchObject({ id: 0, x: 8.5, y: 2.2, z: 0, vx: 0, vy: 0, vz: 0, frozen: true, holder: 0xff })
    expect(VOLLEYBALL.serveX).toBe(8.5)
    expect(VOLLEYBALL.serveY).toBe(2.2)
    expect(run(f, [A(), B()], SERVE_OPEN_STEPS - 1)).toEqual([])
    expect(ball(f)).toMatchObject({ x: 8.5, y: 2.2, z: 0, frozen: true })
  })
  it('觀戰者（team 0）hit：no_team；球不變', () => {
    const f = new Volleyball()
    expect(f.action(pv(0, 8.3, 0, 'o', 5), 'hit', LEFT)).toBe('no_team')
    expect(ball(f).frozen).toBe(true)
  })
  it('非 hit 的動作（kick／shoot／grab／亂寫）一律 wrong_sport，先於隊伍檢查', () => {
    const f = new Volleyball()
    for (const act of ['kick', 'shoot', 'grab', 'serve', '']) {
      expect(f.action(A(), act, 0), act).toBe('wrong_sport')
      expect(f.action(pv(0, 8.3, 0, 'o', 5), act, 0), `觀戰 ${act}`).toBe('wrong_sport')
    }
    expect(ball(f).frozen).toBe(true)
  })
  it('只有發球方能發：虎隊站在球旁按 hit 是 out_of_reach，龍隊才發得了', () => {
    const f = new Volleyball()
    expect(f.action(pv(2, 8.4, 0.3, 'b', 1), 'hit', LEFT)).toBe('out_of_reach')
    expect(ball(f).frozen).toBe(true)
    expect(f.action(A(), 'hit', LEFT)).toBeNull()
    expect(ball(f).frozen).toBe(false)
  })
})

describe('發球權的倒數', () => {
  it('480 步沒發而對方有隊員在 players 清單：球換到對方發球位 (−8.5, 2.2, 0)（凍結）；第 479 步還沒換', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    run(f, P, SERVE_OPEN_STEPS - 1)
    expect(ball(f).x).toBe(8.5)
    run(f, P, 1)
    expect(ball(f)).toMatchObject({ x: -8.5, y: 2.2, z: 0, frozen: true })
    // 現在只有虎隊能發
    expect(f.action(A(-8.3), 'hit', RIGHT)).toBe('out_of_reach')
    expect(f.action(B(), 'hit', RIGHT)).toBeNull()
  })
  it('對方沒人（只有自己隊與觀戰者）：球留在原位、重新倒數；之後對方進場，再 480 步才換', () => {
    const f = new Volleyball()
    const watcher = pv(0, 7, 0, 'o', 5)
    run(f, [A(), watcher], SERVE_OPEN_STEPS)
    expect(ball(f)).toMatchObject({ x: 8.5, frozen: true })
    run(f, [A(), watcher, B()], SERVE_OPEN_STEPS - 1)
    expect(ball(f).x).toBe(8.5)
    run(f, [A(), watcher, B()], 1)
    expect(ball(f).x).toBe(-8.5)
  })
  it('完全沒人：永遠留在原位', () => {
    const f = new Volleyball()
    run(f, [], SERVE_OPEN_STEPS * 3)
    expect(ball(f)).toMatchObject({ x: 8.5, y: 2.2, frozen: true })
  })
  it('兩次交換回到龍隊；換過之後倒數重新開始（不是累計）', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    run(f, P, SERVE_OPEN_STEPS)
    expect(ball(f).x).toBe(-8.5)
    run(f, P, SERVE_OPEN_STEPS - 1)
    expect(ball(f).x).toBe(-8.5)
    run(f, P, 1)
    expect(ball(f).x).toBe(8.5)
  })
  it('發球後倒數不再作用：球在空中飛，不會被拉回發球位', () => {
    const f = new Volleyball()
    serve(f)
    run(f, [A(), B()], 60)
    expect(ball(f).frozen).toBe(false)
    expect(Math.abs(ball(f).x)).toBeLessThan(8)
  })
})

describe('shotSpeed', () => {
  const g = 9.81
  it('發球：arc(y, 5.5, 17)，不看離網距離', () => {
    const s = shotSpeed('serve', 8.5, 2.2)
    expect(s.h).toBeCloseTo(9.046642332942378, 9)
    expect(s.v).toBeCloseTo(8.046489917970444, 9)
    expect(shotSpeed('serve', 0, 2.2)).toEqual(s)
    expect(shotSpeed('serve', 8.5, 2.2)).toEqual(arcRef(2.2, 5.5, 17))
    expect(shotSpeed('serve', 0, 1).v).toBeCloseTo(9.396275858019495, 9)
    expect(shotSpeed('serve', 0, 1).h).toBeCloseTo(8.429432642056295, 9)
  })
  it('墊球：最高點 5 公尺、水平 5 + 1.1d；離網越遠打得越遠，垂直初速只看高度', () => {
    expect(shotSpeed('bump', 0, 0.3).h).toBeCloseTo(2.514436028317968, 9)
    expect(shotSpeed('bump', 0, 0.3).v).toBeCloseTo(9.602812088133351, 9)
    expect(shotSpeed('bump', 4, 1.0).h).toBeCloseTo(4.914557704339892, 9)
    expect(shotSpeed('bump', 4, 1.0).v).toBeCloseTo(8.858893836140041, 9)
    expect(shotSpeed('bump', 8.5, 1.29).h).toBeCloseTo(7.635685706877003, 9)
    expect(shotSpeed('bump', 8.5, 1.29).v).toBeCloseTo(8.531717294894387, 9)
    expect(shotSpeed('bump', 4, 1.0)).toEqual(arcRef(1.0, 5, 5 + 1.1 * 4))
    expect(shotSpeed('bump', 8.5, 0.3).v).toBe(shotSpeed('bump', 0, 0.3).v)
    expect(shotSpeed('bump', 6, 0.3).h).toBeGreaterThan(shotSpeed('bump', 2, 0.3).h)
  })
  it('傳球：最高點 max(y + 2.2, 4.6)，水平 5.5 + 1.15d；y 超過 2.4 時最高點跟著抬高', () => {
    expect(shotSpeed('set', 0, 1.3).h).toBeCloseTo(3.0749555366629044, 9)
    expect(shotSpeed('set', 0, 1.3).v).toBeCloseTo(8.046489917970444, 9)
    expect(shotSpeed('set', 4, 1.8).h).toBeCloseTo(5.858625387980315, 9)
    expect(shotSpeed('set', 4, 1.8).v).toBeCloseTo(7.411882352007485, 9)
    expect(shotSpeed('set', 8.5, 2.39).h).toBeCloseTo(9.316021249996066, 9)
    expect(shotSpeed('set', 8.5, 2.39).v).toBeCloseTo(6.584846239662699, 9)
    // y = 2.5：y + 2.2 = 4.7 > 4.6，最高點 4.7，v = √(2g·2.2)
    expect(shotSpeed('set', 3, 2.5).v).toBeCloseTo(Math.sqrt(2 * g * 2.2), 9)
    expect(shotSpeed('set', 3, 2.9).v).toBeCloseTo(Math.sqrt(2 * g * 2.2), 9)
    // y = 2.4 剛好兩者相等（4.6）
    expect(shotSpeed('set', 3, 2.4)).toEqual(arcRef(2.4, 4.6, 5.5 + 1.15 * 3))
    expect(shotSpeed('set', 3, 2.9)).toEqual(arcRef(2.9, 5.1, 5.5 + 1.15 * 3))
  })
  it('扣球：水平固定 12；垂直 −2.6 + d + 6·reach（reach = clamp(3.1 − y, 0, 0.5)），再取最大 2', () => {
    for (const [d, y, v] of [
      [0.5, 2.6, 0.9],
      [1, 2.8, 0.2],
      [2, 3.1, -0.6],
      [1, 3.1, -1.6],
      [1, 2.9, -0.4],
      [1, 2.4, 1.4],
    ] as const) {
      const s = shotSpeed('spike', d, y)
      expect(s.h, `${d},${y}`).toBe(12)
      expect(s.v, `${d},${y}`).toBeCloseTo(v, 12)
    }
    // reach 夾在 0（y 高過 3.1）：y = 3.5 與 y = 3.1 一樣
    expect(shotSpeed('spike', 2, 3.5).v).toBeCloseTo(-0.6, 12)
    expect(shotSpeed('spike', 2, 9).v).toBeCloseTo(-0.6, 12)
    // reach 夾在 0.5（y 低過 2.6）：y = 2.4 與 y = 2.6 一樣
    expect(shotSpeed('spike', 1, 2.4).v).toBeCloseTo(1.4, 12)
    expect(shotSpeed('spike', 1, 2.6).v).toBeCloseTo(1.4, 12)
    expect(shotSpeed('spike', 1, 0).v).toBeCloseTo(1.4, 12)
    // v 的上限 2：d = 2、y = 2.6 算出 2.4
    expect(shotSpeed('spike', 2, 2.6).v).toBe(2)
    expect(shotSpeed('spike', 6, 2.6).v).toBe(2)
    // 剛好不夾：d = 1.5、y = 2.6 → −2.6 + 1.5 + 3 = 1.9
    expect(shotSpeed('spike', 1.5, 2.6).v).toBeCloseTo(1.9, 12)
  })
  it('短傳 pass：最高點 max(y + 1.6, 3.4)、水平名義 3.2 公尺，不看離網距離', () => {
    expect(shotSpeed('pass', 5, 0.4).h).toBeCloseTo(1.981877779785801, 9)
    expect(shotSpeed('pass', 5, 0.4).v).toBeCloseTo(7.672027111526653, 9)
    expect(shotSpeed('pass', 5, 1.2).h).toBeCloseTo(2.130086733307756, 9)
    expect(shotSpeed('pass', 5, 1.2).v).toBeCloseTo(6.569931506492287, 9)
    expect(shotSpeed('pass', 5, 2.0).h).toBeCloseTo(2.241142565746321, 9)
    expect(shotSpeed('pass', 5, 2.0).v).toBeCloseTo(Math.sqrt(2 * 9.81 * 1.6), 9) // 2.0 + 1.6 = 3.6 > 3.4
    expect(shotSpeed('pass', 5, 1.2)).toEqual(arcRef(1.2, 3.4, 3.2))
    expect(shotSpeed('pass', 5, 2.6)).toEqual(arcRef(2.6, 4.2, 3.2))
    expect(shotSpeed('pass', 0, 1.2)).toEqual(shotSpeed('pass', 8.5, 1.2))
  })
  it('只用 shotSpeed 的種類字串：四種都是有限的正水平速度', () => {
    for (const k of ['serve', 'pass', 'bump', 'set', 'spike'] as ShotKind[]) {
      const s = shotSpeed(k, 3, 1.5)
      expect(Number.isFinite(s.h) && s.h > 0).toBe(true)
      expect(Number.isFinite(s.v)).toBe(true)
    }
  })
})

describe('擊球的種類、弧線與瞄準輔助', () => {
  /** 龍隊發球，球放到 (x, y, z) 後虎隊 b 在球旁擊球；回傳球的初速。 */
  const hitAfterServe = (x: number, y: number, z: number, dir: number, jumped = false) => {
    const f = new Volleyball()
    serve(f)
    put(f, x, y, z)
    const r = f.action(pv(2, x, z, 'b', 1, jumped), 'hit', dir)
    return { f, r, b: ball(f) }
  }
  it('發球：用 serve 弧線；dir 正對對方半場中心時速度就是 shotSpeed(serve)', () => {
    const f = new Volleyball()
    serve(f)
    const b = ball(f)
    const s = shotSpeed('serve', 8.5, 2.2)
    expect(b.vx).toBeCloseTo(-s.h, 12)
    expect(b.vy).toBeCloseTo(s.v, 12)
    expect(b.vz).toBeCloseTo(0, 12)
    expect(b.frozen).toBe(false)
    expect(b).toMatchObject({ x: 8.5, y: 2.2, z: 0 })
  })
  it('發球一律有瞄準輔助：dir 朝側邊或朝自己後方也各被拉 30% 往對方半場中心', () => {
    const toward = (dir: number) => {
      const f = new Volleyball()
      serve(f, A(), dir)
      return { vx: ball(f).vx, vz: ball(f).vz }
    }
    const check = (dir: number, fx: number, fz: number) => {
      let x = fx * (1 - AIM_PULL) + -1 * AIM_PULL // 目標方向是 −x（從 8.5 到 −4.5 的 −13）
      let z = fz * (1 - AIM_PULL)
      const n = Math.hypot(x, z)
      x /= n
      z /= n
      const h = shotSpeed('serve', 8.5, 2.2).h
      const v = toward(dir)
      expect(v.vx, `dir ${dir}`).toBeCloseTo(x * h, 9)
      expect(v.vz, `dir ${dir}`).toBeCloseTo(z * h, 9)
    }
    check(0, 0, 1) // +z：0.7·(0,1) + 0.3·(−1,0)
    check(PI, 0, -1) // −z
    check(RIGHT, 1, 0) // 朝自己後方（+x）：0.7 − 0.3 = 0.4 仍朝 +x
    expect(toward(RIGHT).vx).toBeGreaterThan(0)
  })
  it('墊球（擊球點 y < 1.3）與傳球（1.3 ≤ y）的分界；正對中心時速度是 shotSpeed 的 h 與 v', () => {
    const x = -4
    for (const [y, kind] of [
      [0.3, 'bump'],
      [1.29, 'bump'],
      [BUMP_Y, 'set'],
      [1.31, 'set'],
      [2.5, 'set'],
    ] as const) {
      const { r, b } = hitAfterServe(x, y, 0, RIGHT)
      expect(r, `y ${y}`).toBeNull()
      const s = shotSpeed(kind, 4, y)
      expect(b.vx, `y ${y}`).toBeCloseTo(s.h, 9)
      expect(b.vy, `y ${y}`).toBeCloseTo(s.v, 9)
    }
  })
  it('扣球：y ≥ 2.6 而且離網 ≤ 2（要 jumped 才搆得到）；超過 2 公尺的高球當傳球', () => {
    const cases: Array<[number, number, boolean, ShotKind]> = [
      [-1, 2.6, true, 'spike'],
      [-2, 2.6, true, 'spike'], // d = 2 剛好
      [-1.99, 2.8, true, 'spike'],
      [-2.01, 2.6, true, 'set'],
      [-3, 3.0, true, 'set'],
      [-1, 2.59, false, 'set'], // 不到 2.6：傳球
      [-1, 2.59, true, 'set'],
    ]
    for (const [x, y, jumped, kind] of cases) {
      const { r, b } = hitAfterServe(x, y, 0, RIGHT, jumped)
      expect(r, `${x},${y}`).toBeNull()
      const s = shotSpeed(kind, -x, y)
      if (kind === 'spike') {
        expect(b.vx, `${x},${y}`).toBeCloseTo(12, 9) // 不輔助：dir 正對 +x，本來就是 12
        expect(b.vy, `${x},${y}`).toBeCloseTo(s.v, 9)
      } else {
        expect(speedOf(b).h, `${x},${y}`).toBeCloseTo(s.h, 9)
        expect(b.vy, `${x},${y}`).toBeCloseTo(s.v, 9)
      }
    }
  })
  it('扣球不做瞄準輔助：斜 0.9 rad 出手照著 dir 飛；傳球同樣的方向（59°外）則被拉', () => {
    const { b } = hitAfterServe(-1, 2.8, 0, 0.9, true) // forward = sin 0.9 = 0.78：不是 pass
    expect(b.vx).toBeCloseTo(12 * Math.sin(0.9), 9)
    expect(b.vz).toBeCloseTo(12 * Math.cos(0.9), 9)
    expect(AIM_CONE_COS).toBe(0.5)
  })
  it('墊球／傳球的瞄準輔助：出手方向與中心方向夾 59° 內被拉（0.7 : 0.3），61° 不拉', () => {
    const x = -4.6
    const h = shotSpeed('bump', 4.6, 1).h
    for (const [deg, assisted] of [
      [0, true],
      [45, true],
      [59, true],
      [61, false],
    ] as const) {
      for (const sign of [1, -1]) {
        const dir = RIGHT + sign * deg * DEG
        const { r, b } = hitAfterServe(x, 1, 0, dir)
        expect(r).toBeNull()
        // 單位方向 (sin dir, cos dir)；中心在 +x
        let fx = Math.sin(dir)
        let fz = Math.cos(dir)
        if (assisted) {
          fx = fx * 0.7 + 0.3
          fz = fz * 0.7
          const n = Math.hypot(fx, fz)
          fx /= n
          fz /= n
        }
        expect(b.vx, `${deg}° ${sign}`).toBeCloseTo(fx * h, 9)
        expect(b.vz, `${deg}° ${sign}`).toBeCloseTo(fz * h, 9)
      }
    }
  })
  it('瞄準的中心是對方半場中心 (∓4.5, 0)，也看球的 z：球在 z = 3 時出手方向被拉向 −z', () => {
    const { b } = hitAfterServe(-4, 1, 3, RIGHT)
    // 目標方向 (8.5, −3) 單位化，與 (1, 0) 以 0.7 : 0.3 混合
    const tn = Math.hypot(8.5, 3)
    let fx = 0.7 + (0.3 * 8.5) / tn
    let fz = (0.3 * -3) / tn
    const n = Math.hypot(fx, fz)
    fx /= n
    fz /= n
    const h = shotSpeed('bump', 4, 1).h
    expect(b.vx).toBeCloseTo(fx * h, 9)
    expect(b.vz).toBeCloseTo(fz * h, 9)
    expect(b.vz).toBeLessThan(0)
  })
  it('龍隊擊球的中心在 −4.5（虎隊半場）', () => {
    const f = new Volleyball()
    serve(f)
    put(f, -5, 1, 0)
    expect(f.action(pv(2, -5, 0, 'b', 1), 'hit', RIGHT)).toBeNull() // 虎隊先打，換邊
    put(f, 6, 1, 0)
    expect(f.action(pv(1, 6, 0, 'a', 0), 'hit', LEFT + 1.0)).toBeNull() // 偏 1.0 rad ≈ 57.3°（錐形內）
    const dir = LEFT + 1.0
    let fx = Math.sin(dir)
    let fz = Math.cos(dir)
    // 目標方向 (−10.5, 0) → (−1, 0)
    fx = fx * 0.7 - 0.3
    fz = fz * 0.7
    const n = Math.hypot(fx, fz)
    expect(ball(f).vx).toBeCloseTo((fx / n) * shotSpeed('bump', 6, 1).h, 9)
    expect(ball(f).vz).toBeCloseTo((fz / n) * shotSpeed('bump', 6, 1).h, 9)
  })
  it('球剛好在瞄準中心上（距離 0）：不除以零，照 dir 出手', () => {
    const { r, b } = hitAfterServe(4.5, 1, 0, 0.6)
    expect(r).toBeNull()
    const h = shotSpeed('bump', 4.5, 1).h
    expect(b.vx).toBeCloseTo(h * Math.sin(0.6), 9)
    expect(b.vz).toBeCloseTo(h * Math.cos(0.6), 9)
    expect(Number.isFinite(b.vx + b.vz)).toBe(true)
  })
  it('短傳 pass 的判定：朝對方那一邊的分量 forward < 0.3 是 pass，0.29 是、0.31 不是；龍隊攻 −x（forward = −sin dir）、虎隊攻 +x（forward = sin dir）', () => {
    const forwardToDir = (f: number, sign: number) => Math.asin(f) * sign // sin dir = f
    for (const f of [0.29, 0.31]) {
      // 虎隊：forward = sin dir
      const t = hitAfterServe(-4, 1, 0, forwardToDir(f, 1))
      expect(t.r).toBeNull()
      const kind = f < 0.3 ? 'pass' : 'bump'
      const h = shotSpeed(kind === 'pass' ? 'pass' : 'bump', 4, 1).h
      const dir = forwardToDir(f, 1)
      // forward 0.29／0.31 都在錐形（cos 0.5）之外：兩種都不輔助，照 dir 飛，只有速度大小不同
      expect(t.b.vx).toBeCloseTo(h * Math.sin(dir), 9)
      expect(t.b.vz).toBeCloseTo(h * Math.cos(dir), 9)
      // 龍隊：forward = −sin dir
      const f2 = new Volleyball()
      serve(f2)
      put(f2, -5, 1, 0)
      expect(f2.action(pv(2, -5, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
      put(f2, 4, 1, 0)
      const dir2 = forwardToDir(f, -1)
      expect(f2.action(pv(1, 4, 0, 'a', 0), 'hit', dir2)).toBeNull()
      const bb = ball(f2)
      const h2 = shotSpeed(kind === 'pass' ? 'pass' : 'bump', 4, 1).h
      expect(Math.hypot(bb.vx, bb.vz)).toBeCloseTo(h2, 9)
      expect(bb.vx).toBeCloseTo(h2 * Math.sin(dir2), 9)
    }
    expect(PASS_COS).toBe(0.3)
  })
  it('短傳：側向或往後都是 pass（初速 = shotSpeed(pass)，不輔助）；pass 優先於扣球（網前高球往後打也是 pass），而且算一次觸球', () => {
    for (const dir of [0, PI, LEFT, LEFT + 1.3]) {
      const { r, b } = hitAfterServe(-4, 1.2, 0, dir)
      expect(r, `dir ${dir}`).toBeNull()
      const s = shotSpeed('pass', 4, 1.2)
      expect(b.vx, `dir ${dir}`).toBeCloseTo(s.h * Math.sin(dir), 9)
      expect(b.vz, `dir ${dir}`).toBeCloseTo(s.h * Math.cos(dir), 9)
      expect(b.vy, `dir ${dir}`).toBeCloseTo(s.v, 9)
    }
    // 網前（d = 1）高 2.8、jumped、往後（−x）打：pass，不是扣球
    const { r, b } = hitAfterServe(-1, 2.8, 0, LEFT, true)
    expect(r).toBeNull()
    expect(b.vx).toBeCloseTo(-shotSpeed('pass', 1, 2.8).h, 9)
    expect(b.vy).toBeCloseTo(shotSpeed('pass', 1, 2.8).v, 9)
    // 同一個球往前（+x）打才是扣球
    const sp = hitAfterServe(-1, 2.8, 0, RIGHT, true)
    expect(sp.b.vx).toBeCloseTo(12, 9)
    // 虎隊側向 pass 算第 1 次觸球：同隊隊友再 pass（過了寬限）是第 2 次，之後第 3 次 OK、第 4 次 fault
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    const order = ['b1', 'b2', 'b3', 'b4']
    const outs: Outcome[] = []
    for (let k = 0; k < 4; k++) {
      put(f, -4, 1.2, 0)
      expect(f.action(pv(2, -4, 0, order[k]!, 2 + k), 'hit', 0)).toBeNull()
      outs.push(...run(f, P, 30))
    }
    expect(outs).toEqual([{ t: 'score', side: 0, reason: 'fault' }]) // 只有第 4 次失分
  })
  it('擊球時球被放在擊球點、解凍，並從那一點出發（不是玩家的位置）', () => {
    const { b } = hitAfterServe(-3, 1.1, 0.4, RIGHT)
    expect(b).toMatchObject({ x: -3, y: 1.1, z: 0.4, frozen: false })
  })
})

describe('可及範圍', () => {
  const tryHit = (x: number, y: number, z: number, p: PlayerView) => {
    const f = new Volleyball()
    serve(f)
    put(f, x, y, z)
    return f.action(p, 'hit', RIGHT)
  }
  it('水平距離 1.3 公尺：1.29 打得到、1.31 打不到（x 與 z 的對角線也算）', () => {
    expect(HIT_REACH).toBe(1.3)
    expect(tryHit(-4, 1, 0, pv(2, -4 - 1.29, 0, 'b', 1))).toBeNull()
    expect(tryHit(-4, 1, 0, pv(2, -4 - 1.31, 0, 'b', 1))).toBe('out_of_reach')
    expect(tryHit(-4, 1, 0, pv(2, -4, 1.29, 'b', 1))).toBeNull()
    expect(tryHit(-4, 1, 0, pv(2, -4, -1.31, 'b', 1))).toBe('out_of_reach')
    expect(tryHit(-4, 1, 0, pv(2, -4 + 0.91, 0.91, 'b', 1))).toBeNull() // √2·0.91 = 1.287
    expect(tryHit(-4, 1, 0, pv(2, -4 + 0.93, 0.93, 'b', 1))).toBe('out_of_reach') // 1.315
  })
  it('不看高度差以外的方向、不需要面向球（dir 朝背對球的方向照樣打得到）', () => {
    const f = new Volleyball()
    serve(f)
    put(f, -4, 1, 0)
    expect(f.action(pv(2, -5, 0, 'b', 1), 'hit', LEFT)).toBeNull() // 球在玩家的 +x，dir 朝 −x
  })
  it('高度：0.2 ≤ y ≤ 2.6（不跳）；跳起來上限 3.1', () => {
    expect([HIT_MIN_Y, HIT_MAX_Y, HIT_MAX_Y_JUMP]).toEqual([0.2, 2.6, 3.1])
    const P = (jumped?: boolean) => pv(2, -4, 0, 'b', 1, jumped)
    expect(tryHit(-4, 0.19, 0, P())).toBe('out_of_reach')
    expect(tryHit(-4, 0.2, 0, P())).toBeNull()
    expect(tryHit(-4, 2.6, 0, P())).toBeNull()
    expect(tryHit(-4, 2.61, 0, P())).toBe('out_of_reach')
    expect(tryHit(-4, 2.61, 0, P(false))).toBe('out_of_reach')
    expect(tryHit(-4, 2.61, 0, P(true))).toBeNull()
    expect(tryHit(-4, 3.1, 0, P(true))).toBeNull()
    expect(tryHit(-4, 3.11, 0, P(true))).toBe('out_of_reach')
    expect(tryHit(-4, 0.19, 0, P(true))).toBe('out_of_reach')
  })
  it('發球位 (8.5, 2.2) 在不跳的範圍內：龍隊站在 1.29 公尺處就能發', () => {
    const f = new Volleyball()
    expect(f.action(A(8.5 - 1.31), 'hit', LEFT)).toBe('out_of_reach')
    expect(f.action(A(8.5 - 1.29), 'hit', LEFT)).toBeNull()
  })
})

describe('延遲補償', () => {
  /** 龍隊發球後走 c 步，回傳每一步結束後的球位置（索引 = 步數，0 是發球位）。 */
  const flight = (c: number) => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    const rec = [{ x: ball(f).x, y: ball(f).y, z: ball(f).z }]
    for (let i = 0; i < c; i++) {
      f.step(P)
      rec.push({ x: ball(f).x, y: ball(f).y, z: ball(f).z })
    }
    return { f, rec }
  }
  const c = 106 // 球還在空中（約第 107 步落地）；rec[c − 17] 是視窗最舊的點，y ≈ 2.45
  it('發球後第 106 步：視窗是 rec[89..106]（TRAIL_STEPS = 18，含目前的點）', () => {
    expect(TRAIL_STEPS).toBe(18)
    const { rec } = flight(c)
    expect(rec[c - 17]!.y).toBeLessThanOrEqual(HIT_MAX_Y)
  })
  it('只搆得到視窗最舊的點時打得到，球從那一點出發', () => {
    const { f, rec } = flight(c)
    const old = rec[c - 17]!
    // 站在最舊的點後方 1.25 公尺（球往 −x 飛，所以 +1.25）：最舊的點 1.25 內，下一個點 ≥ 1.37
    expect(Math.abs(rec[c - 16]!.x - (old.x + 1.25))).toBeGreaterThan(HIT_REACH)
    expect(f.action(pv(2, old.x + 1.25, old.z, 'b', 1), 'hit', RIGHT)).toBeNull()
    expect(ball(f)).toMatchObject({ x: old.x, y: old.y, z: old.z })
  })
  it('窗外的點（再早一步）打不到：out_of_reach，球不變', () => {
    const { f, rec } = flight(c)
    const out = rec[c - 18]!
    const before = { ...ball(f) }
    expect(f.action(pv(2, out.x + 1.25, out.z, 'b', 1), 'hit', RIGHT)).toBe('out_of_reach')
    expect(ball(f)).toEqual(before)
  })
  it('由新到舊：多個點都搆得到時取最新的那一個', () => {
    const { f, rec } = flight(c)
    const me = pv(2, rec[c - 10]!.x, rec[c - 10]!.z, 'b', 1)
    let want = rec[c]!
    for (let i = c; i >= c - 17; i--) {
      const q = rec[i]!
      if (q.y >= HIT_MIN_Y && q.y <= HIT_MAX_Y && Math.hypot(q.x - me.x, q.z - me.z) <= HIT_REACH) {
        want = q
        break
      }
    }
    expect(f.action(me, 'hit', RIGHT)).toBeNull()
    expect(ball(f)).toMatchObject({ x: want.x, y: want.y, z: want.z })
    expect(want).not.toBe(rec[c - 10]) // 確實不是最舊的、也不是玩家站的那一點
  })
  it('舊的點高度也要在範圍內：球在 3 公尺高飛過的位置打不到', () => {
    const { f, rec } = flight(60)
    const q = rec[60]!
    expect(q.y).toBeGreaterThan(HIT_MAX_Y)
    expect(f.action(pv(2, q.x, q.z, 'b', 1), 'hit', RIGHT)).toBe('out_of_reach')
  })
  it('擊球後軌跡清空：同一隊的第二次擊球（過了寬限期）只看擊球之後的點', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    const origin = { x: ball(f).x, y: ball(f).y, z: ball(f).z }
    run(f, P, 40)
    // 球已經飛遠，發球位附近（舊的點）不可再被打到
    expect(f.action(A(origin.x), 'hit', LEFT)).toBe('out_of_reach')
  })
})

describe('同隊連擊（最多三次）', () => {
  /** 一隊的一次擊球：球放到 (x, 1, 0) 後由 who 擊（球不動，所以不會因為高度被拒）。 */
  const touch = (f: Volleyball, who: PlayerView, x: number) => {
    put(f, x, 1, 0)
    return f.action({ ...who, x, z: 0 }, 'hit', who.team === 2 ? RIGHT : LEFT)
  }
  const T1 = (id: string, n: number) => pv(2, 0, 0, id, n)
  const T2 = (id: string, n: number) => pv(1, 0, 0, id, n)
  it('常數：三次、寬限 30 步、倒數 480 步、得分後 120 步', () => {
    expect([MAX_TOUCHES, REHIT_GRACE_STEPS, SERVE_OPEN_STEPS, DEAD_STEPS]).toEqual([3, 30, 480, 120])
  })
  it('寬限期：擊球後第 29 步 out_of_reach 而且不算觸球，第 30 步才可擊；被拒的那次不計入三次', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    run(f, P, 20)
    const hit1 = touch(f, T1('b1', 1), -4) // 虎隊第 1 次（虎隊之前是龍隊發球，換隊）
    expect(hit1).toBeNull()
    // 站在原地等：每一步都把球放回去，不讓它飛走
    const wait = (k: number) => {
      for (let i = 0; i < k; i++) {
        const b = ball(f)
        const keep = { x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz }
        f.step(P)
        Object.assign(b, keep)
      }
    }
    wait(28)
    expect(touch(f, T1('b2', 2), -4)).toBe('out_of_reach') // 擊球後第 28 步
    wait(1)
    expect(touch(f, T1('b2', 2), -4)).toBe('out_of_reach') // 第 29 步
    expect(ball(f)).toMatchObject({ x: -4, y: 1, z: 0, vx: 0, vy: 0, vz: 0 }) // 被拒絕：球不變
    wait(1)
    expect(touch(f, T1('b2', 2), -4)).toBeNull() // 第 30 步：第 2 次觸球
    wait(30)
    expect(touch(f, T1('b3', 3), -4)).toBeNull() // 第 3 次（若被拒的算進去這裡就是第 5 次，早就失分）
    wait(30)
    expect(touch(f, T1('b4', 4), -4)).toBeNull() // 第 4 次：接受（回 null），但是失分
    const out = f.step(P)
    expect(out).toEqual([{ t: 'score', side: 0, reason: 'fault' }])
  })
  it('第四次觸球：對方（龍）得分 reason fault、沒有 by，球不改向；之後 120 步內 out_of_reach，球回到龍隊發球位', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    const run30 = () => run(f, P, 30)
    // 把前三次放在同一個固定位置，球每次被重新放過
    for (let k = 1; k <= 3; k++) {
      expect(touch(f, T1('b' + k, k), -4), `touch ${k}`).toBeNull()
      run30()
    }
    put(f, -4, 1, 0, 0.5, 0.25, -0.75)
    const before = { ...ball(f) }
    expect(f.action({ ...T1('b9', 9), x: -4 }, 'hit', RIGHT)).toBeNull()
    expect(ball(f)).toEqual(before) // 不改向、不重設位置
    expect(f.step(P).filter((o) => o.t === 'score')).toEqual([{ t: 'score', side: 0, reason: 'fault' }])
    // 得分後
    for (let i = 0; i < DEAD_STEPS - 2; i++) {
      f.step(P)
      if (i === 10) expect(f.action(A(ball(f).x), 'hit', LEFT), 'dead').toBe('out_of_reach')
    }
    expect(ball(f).frozen).toBe(false)
    f.step(P)
    expect(ball(f)).toMatchObject({ x: 8.5, y: 2.2, z: 0, frozen: true })
  })
  it('第四次觸球由龍隊犯規：虎隊（side 1）得分', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f) // 發球算第 1 次
    run(f, P, 30)
    expect(touch(f, T2('a2', 2), 5)).toBeNull() // 第 2 次
    run(f, P, 30)
    expect(touch(f, T2('a3', 3), 5)).toBeNull() // 第 3 次
    run(f, P, 30)
    expect(touch(f, T2('a4', 4), 5)).toBeNull() // 第 4 次：fault
    expect(f.step(P)).toEqual([{ t: 'score', side: 1, reason: 'fault' }])
  })
  it('發球算第一次觸球，而且發球之後同隊馬上再擊也有寬限（不是發球階段）', () => {
    const f = new Volleyball()
    serve(f)
    expect(touch(f, T2('a2', 2), 8.5)).toBe('out_of_reach')
  })
  it('同一個人連擊算同一隊的連擊（發球後同一人三次、第四次也失分）', () => {
    const g = new Volleyball()
    const P = [A(), B()]
    run(g, P, SERVE_OPEN_STEPS)
    expect(g.action(B(), 'hit', RIGHT)).toBeNull() // b 發球（第 1 次）
    for (let k = 2; k <= 3; k++) {
      run(g, P, 30)
      expect(touch(g, B(), -4), `b ${k}`).toBeNull()
    }
    run(g, P, 30)
    expect(touch(g, B(), -4)).toBeNull()
    expect(g.step(P)).toEqual([{ t: 'score', side: 0, reason: 'fault' }])
  })
  it('對方擊球之後觸球數重算：虎 2 次、龍 1 次、虎再 3 次都不失分，之後第 4 次才 fault', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    run(f, P, 30)
    const hits: Array<[PlayerView, number]> = [
      [T1('b1', 1), -4],
      [T1('b2', 2), -4],
      [T2('a2', 2), 3], // 龍隊：虎隊的觸球數歸零
      [T1('b3', 3), -4],
      [T1('b4', 4), -4],
      [T1('b5', 5), -4],
    ]
    for (const [who, x] of hits) {
      run(f, P, 30)
      expect(touch(f, who, x), who.id).toBeNull()
    }
    expect(run(f, P, 1).filter((o) => o.t === 'score')).toEqual([]) // 第三次之後沒有失分
    run(f, P, 30)
    expect(touch(f, T1('b6', 6), -4)).toBeNull() // 第 4 次
    expect(f.step(P)).toEqual([{ t: 'score', side: 0, reason: 'fault' }])
  })
})

describe('落地得分', () => {
  /** 龍隊發球、虎隊 b 擊了一球之後（last = 虎隊 b），把球放到 (x, y, z) 往下掉。 */
  const afterB = (last: 'b' | 'a') => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    put(f, -5, 1, 0)
    expect(f.action(pv(2, -5, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
    if (last === 'a') {
      run(f, P, 30)
      put(f, 5, 1, 0)
      expect(f.action(pv(1, 5, 0, 'a', 0), 'hit', LEFT)).toBeNull()
    }
    return { f, P }
  }
  const drop = (f: Volleyball, P: PlayerView[], x: number, z: number) => {
    put(f, x, 0.3, z, 0, -3, 0)
    return untilScore(f, P, 30).out
  }
  it('虎隊最後擊球、落在龍隊場內（+x）：虎隊得分 rally，by 是擊球的虎隊員', () => {
    const { f, P } = afterB('b')
    expect(drop(f, P, 5, 1)).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
  })
  it('虎隊最後擊球、落在自己場內（−x）：龍隊得分 rally，沒有 by（最後擊球者不是得分方）', () => {
    const { f, P } = afterB('b')
    const o = drop(f, P, -5, -1)
    expect(o).toEqual({ t: 'score', side: 0, reason: 'rally' })
    expect(o).not.toHaveProperty('by')
  })
  it('龍隊最後擊球：落在虎隊場內龍隊得分且有 by；落在龍隊自己場內虎隊得分沒有 by', () => {
    const a = afterB('a')
    expect(drop(a.f, a.P, -3, 2)).toEqual({ t: 'score', side: 0, by: 'a', reason: 'rally' })
    const b = afterB('a')
    expect(drop(b.f, b.P, 3, 2)).toEqual({ t: 'score', side: 1, reason: 'rally' })
  })
  it('場外：最後擊球的那一隊失分，reason out，沒有 by（四邊都算）', () => {
    for (const [x, z] of [
      [9.6, 0],
      [-9.6, 0],
      [3, 4.6],
      [-3, -4.6],
    ] as const) {
      const v = afterB('b')
      expect(drop(v.f, v.P, x, z), `虎 ${x},${z}`).toEqual({ t: 'score', side: 0, reason: 'out' })
      const w = afterB('a')
      expect(drop(w.f, w.P, x, z), `龍 ${x},${z}`).toEqual({ t: 'score', side: 1, reason: 'out' })
    }
  })
  it('邊線上算場內（以球心判斷）：|x| = 9、|z| = 4.5 都是場內', () => {
    const a = afterB('b')
    expect(drop(a.f, a.P, 9, 0)).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
    const b = afterB('b')
    expect(drop(b.f, b.P, -4, 4.5)).toEqual({ t: 'score', side: 0, reason: 'rally' })
    const c = afterB('b')
    expect(drop(c.f, c.P, -4, 4.51)).toEqual({ t: 'score', side: 0, reason: 'out' })
    const d = afterB('b')
    expect(drop(d.f, d.P, -9.02, 0)).toEqual({ t: 'score', side: 0, reason: 'out' })
  })
  it('x = 0 的落點算虎隊半場（x > 0 才是龍隊）：現行行為，記下來以免 Rust 寫成相反', () => {
    const a = afterB('a')
    expect(drop(a.f, a.P, 0, 3)).toEqual({ t: 'score', side: 0, by: 'a', reason: 'rally' })
  })
  it('得分後：球繼續彈跳（不凍結），120 步後懸在得分方的發球位；期間所有 hit 都是 out_of_reach', () => {
    const { f, P } = afterB('b')
    expect(drop(f, P, 5, 1)).toMatchObject({ side: 1 })
    expect(ball(f).frozen).toBe(false)
    for (let i = 1; i < DEAD_STEPS; i++) {
      const o = f.step(P)
      expect(o).toEqual([])
      if (i % 40 === 0) {
        const b = ball(f)
        expect(f.action(pv(2, b.x, b.z, 'b', 1), 'hit', RIGHT), `dead ${i}`).toBe('out_of_reach')
        expect(f.action(pv(1, b.x, b.z, 'a', 0), 'hit', LEFT), `dead ${i}`).toBe('out_of_reach')
      }
    }
    expect(ball(f).frozen).toBe(false)
    f.step(P)
    // 虎隊得分：球懸在虎隊發球位 (−8.5, 2.2, 0)
    expect(ball(f)).toMatchObject({ x: -8.5, y: 2.2, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
    expect(f.action(A(-8.3), 'hit', RIGHT)).toBe('out_of_reach') // 龍隊不是發球方
    expect(f.action(B(), 'hit', RIGHT)).toBeNull()
  })
  it('得分的是龍隊：球回龍隊發球位；得分後的發球方 480 步沒發，才換對方', () => {
    const { f, P } = afterB('b')
    expect(drop(f, P, -5, 1)).toMatchObject({ side: 0 })
    run(f, P, DEAD_STEPS)
    expect(ball(f)).toMatchObject({ x: 8.5, y: 2.2, frozen: true })
    run(f, P, SERVE_OPEN_STEPS)
    expect(ball(f).x).toBe(-8.5)
  })
  it('一分只回報一次：得分之後球再落地、再彈都不再有結果', () => {
    const { f, P } = afterB('b')
    drop(f, P, 5, 1)
    expect(run(f, P, DEAD_STEPS - 1)).toEqual([])
  })
})

describe('網與網底', () => {
  it('球從網底（y < 1.4）穿過去：不撞網，照落點判（虎隊低球從 x = −0.2 打過去落在龍隊場內，虎隊得分）', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    put(f, -0.2, 0.3, 0)
    expect(f.action(pv(2, -0.2, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
    let crossY = NaN
    let prev = ball(f).x
    let out: Outcome | undefined
    for (let i = 0; i < 300 && !out; i++) {
      out = f.step(P).find((o) => o.t === 'score')
      if (prev < 0 && ball(f).x >= 0 && Number.isNaN(crossY)) crossY = ball(f).y
      prev = ball(f).x
    }
    expect(crossY).toBeLessThan(1.4)
    expect(out).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
    expect(ball(f).x).toBeGreaterThan(0)
  })
  it('撞網面（y 在 1.4～2.43）：彈回原來的那一側，不判犯規；落在虎隊自己場內，龍隊得分', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    put(f, -0.5, 0.3, 0) // 離網 0.5 公尺的低球過不了網（已知限制）
    expect(f.action(pv(2, -0.5, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
    let maxX = -Infinity
    let out: Outcome | undefined
    for (let i = 0; i < 400 && !out; i++) {
      out = f.step(P).find((o) => o.t === 'score')
      maxX = Math.max(maxX, ball(f).x)
    }
    expect(maxX).toBeLessThan(0.1)
    expect(out).toEqual({ t: 'score', side: 0, reason: 'rally' })
  })
})

/** 手感回歸：含網的場地，正對網出手，從各個離網距離與高度都要過網並落在對方場內。 */
describe('手感回歸（含網的 VOLLEYBALL_COURT）', () => {
  interface Row {
    side: 0 | 1
    d: number
    y: number
    kind: string
    off: number
    crossY: number
    landX: number
    landZ: number
    reason: string
    scorer: number
  }
  /** side 0 龍隊擊球（朝 −x）、1 虎隊（朝 +x）；d 離網距離，y 擊球點高度。 */
  const shoot = (side: 0 | 1, d: number, y: number, jumped: boolean, off = 0): Row => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    const sgn = side === 0 ? 1 : -1
    if (side === 0) {
      // 龍隊要擊的球：先讓虎隊打一次，避免龍隊的連擊寬限
      put(f, -5, 1, 0)
      expect(f.action(pv(2, -5, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
    }
    // 斜打時從場的一邊（z = ±2.5）打向對角，才不會一開始就偏出邊線
    const z0 = off ? (side === 1 ? 2.5 : -2.5) : 0
    put(f, sgn * d, y, z0)
    const r = f.action(pv(side + 1, sgn * d, z0, side === 0 ? 'a' : 'b', side, jumped), 'hit', (side === 0 ? LEFT : RIGHT) + off)
    expect(r).toBeNull()
    const kind = d <= SPIKE_D && y >= SPIKE_Y ? 'spike' : y < BUMP_Y ? 'bump' : 'set'
    let crossY = NaN
    let prev = ball(f).x
    let out: Outcome | undefined
    for (let i = 0; i < 600 && !out; i++) {
      out = f.step(P).find((o) => o.t === 'score')
      const b = ball(f)
      if (Math.sign(prev) !== Math.sign(b.x) && Number.isNaN(crossY)) crossY = b.y
      prev = b.x
    }
    const b = ball(f)
    return { side, d, y, kind, off, crossY, landX: b.x, landZ: b.z, reason: out && out.t === 'score' ? out.reason : 'none', scorer: out && out.t === 'score' ? out.side : -1 }
  }
  const NET_TOP = 2.43
  const grid: Array<[number, number, boolean, number]> = []
  for (const d of [2, 4, 6, 8.5]) for (const y of [0.3, 0.8, 1.29, 1.3, 1.8, 2.39]) grid.push([d, y, false, 0])
  for (const off of [0, 0.7]) for (const d of [0.5, 1, 1.5, 2]) for (const y of [2.6, 2.8, 3.1]) grid.push([d, y, true, off])
  const rows: Row[] = []
  for (const side of [1, 0] as const) for (const [d, y, j, off] of grid) rows.push(shoot(side, d, y, j, off))

  it.each(rows.map((r) => [`${r.side === 0 ? '龍' : '虎'} ${r.kind} d=${r.d} y=${r.y}${r.off ? ` 斜 ${r.off} rad` : ''}`, r] as const))('%s：過網（高過網頂）並落在對方場內', (_, r) => {
    expect(r.reason).toBe('rally')
    // 擊球的隊得分（落在對方半場）
    expect(r.scorer).toBe(r.side)
    // 對方半場 0～9 公尺內、場寬內
    const opp = r.side === 0 ? -1 : 1
    expect(r.landX * opp).toBeGreaterThan(0)
    expect(Math.abs(r.landX)).toBeLessThanOrEqual(9)
    expect(Math.abs(r.landZ)).toBeLessThanOrEqual(4.5)
    // 過網時高過網頂加球半徑（不擦網）
    expect(r.crossY).toBeGreaterThan(NET_TOP + VOLLEYBALL_BALL.radius + (r.kind === 'spike' ? 0.08 : 0))
  })
  it('發球：龍隊從發球位發，虎隊換發後從 (−8.5, 2.2) 發，都落在對方場內並高過網', () => {
    for (const side of [0, 1] as const) {
      const f = new Volleyball()
      const P = [A(), B()]
      if (side === 1) run(f, P, SERVE_OPEN_STEPS)
      expect(f.action(side === 0 ? A() : B(), 'hit', side === 0 ? LEFT : RIGHT)).toBeNull()
      let prev = ball(f).x
      let crossY = NaN
      let out: Outcome | undefined
      for (let i = 0; i < 300 && !out; i++) {
        out = f.step(P).find((o) => o.t === 'score')
        if (Math.sign(prev) !== Math.sign(ball(f).x) && Number.isNaN(crossY)) crossY = ball(f).y
        prev = ball(f).x
      }
      expect(out, `side ${side}`).toMatchObject({ t: 'score', side, reason: 'rally' })
      expect(Math.sign(ball(f).x)).toBe(side === 0 ? -1 : 1)
      expect(crossY).toBeGreaterThan(NET_TOP + VOLLEYBALL_BALL.radius)
      expect(Math.abs(ball(f).z)).toBeLessThanOrEqual(4.5)
    }
  })
  describe('短傳 pass（側向）：離出手點 2.5～3.2 公尺、不過網、滯空 1.2～1.7 秒', () => {
    const passRows: Array<{ side: 0 | 1; y: number; dist: number; secs: number; crossed: boolean }> = []
    for (const side of [1, 0] as const) {
      for (const y of [0.4, 1.2, 2.0]) {
        const f = new Volleyball()
        const P = [A(), B()]
        serve(f)
        const sgn = side === 0 ? 1 : -1
        if (side === 0) {
          put(f, -5, 1, 0)
          expect(f.action(pv(2, -5, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
        }
        put(f, sgn * 5, y, 0)
        expect(f.action(pv(side + 1, sgn * 5, 0, side === 0 ? 'a' : 'b', side), 'hit', 0)).toBeNull() // +z：側向
        let steps = 0
        let crossed = false
        let out: Outcome | undefined
        while (!out && steps < 400) {
          out = f.step(P).find((o) => o.t === 'score')
          steps++
          if (Math.sign(ball(f).x) !== side * 2 - 1 && Math.abs(ball(f).x) > 0.01 && Math.sign(ball(f).x) === -sgn) crossed = true
        }
        passRows.push({ side, y, dist: Math.hypot(ball(f).x - sgn * 5, ball(f).z), secs: steps / 60, crossed })
      }
    }
    it.each(passRows.map((r) => [`${r.side === 0 ? '龍' : '虎'} y=${r.y}`, r] as const))('%s', (_, r) => {
      expect(r.dist).toBeGreaterThanOrEqual(2.5)
      expect(r.dist).toBeLessThanOrEqual(3.2)
      expect(r.secs).toBeGreaterThanOrEqual(1.2)
      expect(r.secs).toBeLessThanOrEqual(1.7)
      expect(r.crossed).toBe(false)
    })
  })
  it('三次觸球的回合用 pass 留在自己半場：虎隊 A 在後場接發球、側向 pass 給隊友 B，B 朝對方傳球過網得分', () => {
    const f = new Volleyball()
    const P = [A(), B()]
    serve(f)
    // 發球約第 102 步降到 (−4.6, 0.9)：A 在那裡接球，往 +z 側向 pass
    let n = 0
    while (!(ball(f).vy < 0 && ball(f).y <= 1.0) && n++ < 300) f.step(P)
    expect(f.action(pv(2, ball(f).x, ball(f).z, 'a1', 2), 'hit', 0)).toBeNull()
    const hit1 = { ...ball(f) }
    // pass 之後球還在虎隊半場；隊友 B 在球落下時接（>30 步之後、y ≤ 1.0）
    let m = 0
    let maxX = -Infinity
    while (!(m > 31 && ball(f).vy < 0 && ball(f).y <= 1.2) && m++ < 300) {
      expect(f.step(P)).toEqual([])
      maxX = Math.max(maxX, ball(f).x)
    }
    expect(maxX).toBeLessThan(0) // 沒過網
    expect(Math.hypot(ball(f).x - hit1.x, ball(f).z - hit1.z)).toBeLessThan(3.3)
    // B 朝 +x 傳球（第 2 次觸球），過網落在龍隊場內
    expect(f.action(pv(2, ball(f).x, ball(f).z, 'b2', 3), 'hit', RIGHT)).toBeNull()
    const r = untilScore(f, P)
    expect(r.out).toMatchObject({ t: 'score', side: 1, by: 'b2', reason: 'rally' })
    expect(ball(f).x).toBeGreaterThan(0)
  })
  it('球場資料：18×9、網在 x = 0（y 1.4～2.43、z ±5）、兩根網柱', () => {
    expect(VOLLEYBALL).toMatchObject({ halfLength: 9, halfWidth: 4.5 })
    expect(VOLLEYBALL_COURT.nets).toEqual([{ axis: 'x', at: 0, from: -5, to: 5, y0: 1.4, y1: 2.43, restitution: 0.3 }])
    expect(VOLLEYBALL_COURT.posts.map((p) => [p.x, p.z])).toEqual([
      [0, -5],
      [0, 5],
    ])
  })
})

describe('共用固定資料 volleyball-script.json', () => {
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
  interface Result {
    step: number
    t: 'score'
    side: number
    by: string | null
    reason: string
  }
  interface Expected {
    ball: { x: number; y: number; z: number; vx: number; vy: number; vz: number; frozen: boolean }
    acks: Array<string | null>
    outcomes: Result[]
    samples: Array<{ step: number; x: number; y: number; z: number; frozen: boolean }>
  }
  interface Case {
    name: string
    steps: number
    players: Pl[]
    script: Array<{ at: number; set?: Pl[]; remove?: number[]; action?: { n: number; action: string; dir: number } }>
    expected?: Expected
  }
  const FIXTURE = new URL('../../../../../server/tests/volleyball-script.json', import.meta.url)
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; cases: Case[] }

  /** 重播規則寫在檔案的 _comment，Rust 照同一套做。 */
  const play = (c: Case): Expected => {
    let players = c.players.map((p) => ({ ...p }))
    const f = new Volleyball()
    const acks: Array<string | null> = []
    const outcomes: Result[] = []
    const samples: Expected['samples'] = []
    for (let step = 0; step < c.steps; step++) {
      for (const s of c.script) {
        if (s.at !== step) continue
        if (s.remove) players = players.filter((p) => !s.remove!.includes(p.n))
        for (const p of s.set ?? []) {
          const i = players.findIndex((q) => q.n === p.n)
          if (i < 0) players.push({ ...p })
          else players[i] = { ...p }
        }
        if (s.action) acks.push(f.action(players.find((q) => q.n === s.action!.n)!, s.action.action, s.action.dir))
      }
      for (const p of players) {
        p.x += p.vx / 60
        p.z += p.vz / 60
      }
      for (const o of f.step(players)) {
        if (o.t !== 'score') throw new Error('排球不該有 ' + o.t)
        outcomes.push({ step, t: 'score', side: o.side, by: o.by ?? null, reason: o.reason })
      }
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
  it('至少 16 個案例，每個都有預期結果', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(16)
    for (const c of file.cases) expect(c.expected, c.name).toBeDefined()
  })
  it('涵蓋的結果種類：rally／fault／out、兩隊、有 by 與沒有 by；拒絕原因；jumped；發球權交換', () => {
    const all = file.cases.flatMap((c) => c.expected!.outcomes)
    expect(all.every((o) => o.t === 'score')).toBe(true)
    expect(new Set(all.map((o) => o.reason))).toEqual(new Set(['rally', 'fault', 'out']))
    expect(new Set(all.map((o) => o.side))).toEqual(new Set([0, 1]))
    expect(all.some((o) => o.by !== null)).toBe(true)
    expect(all.some((o) => o.by === null && o.reason === 'rally')).toBe(true)
    expect(all.every((o) => o.reason === 'rally' || o.by === null)).toBe(true)
    const acks = new Set(file.cases.flatMap((c) => c.expected!.acks))
    for (const r of ['no_team', 'wrong_sport', 'out_of_reach']) expect(acks.has(r), r).toBe(true)
    expect(file.cases.some((c) => c.players.some((p) => p.jumped))).toBe(false) // jumped 由 script 的 set 給
    expect(file.cases.some((c) => c.script.some((s) => s.set?.some((p) => p.jumped)))).toBe(true)
    // 發球權交換：球在虎隊發球位（−8.5）被凍結的取樣
    expect(file.cases.some((c) => c.expected!.samples.some((s) => s.frozen && s.x === -8.5 && s.y === 2.2))).toBe(true)
    // 一場裡有 3 分以上、兩隊都得過分
    const full = file.cases.find((c) => c.expected!.outcomes.length >= 3)!
    expect(new Set(full.expected!.outcomes.map((o) => o.side))).toEqual(new Set([0, 1]))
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
