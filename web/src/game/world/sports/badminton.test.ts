/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BADMINTON } from '../courts'
import { DEAD_STEPS, HIT_MAX_Y, HIT_MAX_Y_JUMP, HIT_MIN_Y, HIT_REACH, ITEM_RACKET, LIFT_Y, RACK_REACH, REHIT_GRACE_STEPS, SERVE_ARM_STEPS, SERVE_OPEN_STEPS, SHOT_FAR, SMASH_Y, TRAIL_STEPS, Badminton, SHUTTLE, shotSpeed, type ShotKind } from './badminton'
import type { Outcome, PlayerView } from './types'

const PI = Math.PI
const RIGHT = PI / 2
const LEFT = -PI / 2
const DEG = PI / 180
const pv = (team: number, x: number, z: number, id: string, n: number, jumped?: boolean): PlayerView => ({ id, n, x, z, vx: 0, vz: 0, team, ...(jumped === undefined ? {} : { jumped }) })
const RACK = BADMINTON.racks[0]!
const A = (x = 3.5, z = 0.4) => pv(1, x, z, 'a', 0)
const B = (x = -5, z = 0) => pv(2, x, z, 'b', 1)

/** 讓這些人各拿一支球拍（站在球拍架旁），再回到各自的位置。 */
const arm = (f: Badminton, ...ps: PlayerView[]): void => {
  for (const p of ps) expect(f.action({ ...p, x: RACK.x, z: RACK.z }, 'grab', 0)).toBeNull()
  f.step(ps)
}
/** 龍隊 a 與虎隊 b 都拿著球拍的開賽場面。 */
const setup = () => {
  const f = new Badminton()
  const a = A()
  const b = B()
  const P = [a, b]
  arm(f, ...P)
  return { f, a, b, P }
}
const ball = (f: Badminton) => f.balls[0]!
/** 龍隊發球（挑球），球進入 rally。 */
const serve = (f: Badminton, a: PlayerView = A(), dir = LEFT) => expect(f.action(a, 'hit', dir)).toBeNull()
/** 把球放到指定的位置與速度（球不再凍結）。 */
const put = (f: Badminton, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) => Object.assign(ball(f), { x, y, z, vx, vy, vz, frozen: false })
/** 往前走直到出現得分，回傳該結果與步數。 */
const untilScore = (f: Badminton, P: PlayerView[], max = 400): { out: Outcome | null; steps: number } => {
  for (let i = 1; i <= max; i++) {
    const o = f.step(P).find((x) => x.t === 'score')
    if (o) return { out: o, steps: i }
  }
  return { out: null, steps: max }
}
/** 龍隊發球後虎隊在 (x, 0) 於 y 高度擊球（球被放到那裡），回傳球的出手速度。 */
const returnShot = (y: number, dir: number, x = -3, extra?: { jumped?: boolean; z?: number }) => {
  const { f, a, b, P } = setup()
  serve(f, a)
  put(f, x, y, extra?.z ?? 0)
  const who = pv(2, x, extra?.z ?? 0, 'b', 1, extra?.jumped)
  const r = f.action(who, 'hit', dir)
  return { f, P, r, v: { ...ball(f) }, b }
}

describe('Badminton 開賽與球拍', () => {
  it('開賽：球懸在龍隊發球位 (3.5, 1.0, 0)、凍結、沒有持有者', () => {
    expect(ball(new Badminton())).toMatchObject({ id: 0, x: 3.5, y: 1, z: 0, vx: 0, vy: 0, vz: 0, frozen: true, holder: 0xff })
  })
  it('非 hit／grab 的動作回 wrong_sport（優先於隊伍檢查）', () => {
    const f = new Badminton()
    for (const act of ['kick', 'shoot', 'bow']) {
      expect(f.action(pv(1, 3.5, 0.4, 'a', 0), act, 0), act).toBe('wrong_sport')
      expect(f.action(pv(0, 3.5, 0.4, 'o', 5), act, 0), act).toBe('wrong_sport')
    }
  })
  it('觀戰者（team 0）grab、hit 回 no_team', () => {
    const f = new Badminton()
    const o = pv(0, RACK.x, RACK.z, 'o', 0)
    expect(f.action(o, 'grab', 0)).toBe('no_team')
    expect(f.action(o, 'hit', 0)).toBe('no_team')
    expect(f.step([o])).toEqual([])
  })
  it('離球拍架 1.5 公尺內才能拿（兩個架子都行），超過回 out_of_reach', () => {
    const f = new Badminton()
    expect(f.action(pv(1, RACK.x, RACK.z + RACK_REACH + 0.01, 'a', 0), 'grab', 0)).toBe('out_of_reach')
    expect(f.action(pv(1, RACK.x, RACK.z + RACK_REACH - 0.01, 'a', 0), 'grab', 0)).toBeNull()
    const other = BADMINTON.racks[1]!
    expect(f.action(pv(2, other.x + 1.2, other.z, 'b', 1), 'grab', 0)).toBeNull()
  })
  it('拿到後下一步回報 hold item 1；再 grab 是放下，回報 item 0；拿放都不影響球', () => {
    const f = new Badminton()
    const a = pv(1, RACK.x, RACK.z, 'a', 0)
    expect(f.action(a, 'grab', 0)).toBeNull()
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: ITEM_RACKET }])
    expect(f.step([a])).toEqual([])
    expect(f.action(a, 'grab', 0)).toBeNull()
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect(ball(f)).toMatchObject({ x: 3.5, y: 1, frozen: true })
  })
  it('hold 是 action 排入佇列、下一次 step 才回報（action 當下 step 前不會有）', () => {
    const f = new Badminton()
    const a = pv(1, RACK.x, RACK.z, 'a', 0)
    f.action(a, 'grab', 0)
    f.action(pv(2, RACK.x, RACK.z, 'b', 1), 'grab', 0)
    expect(f.step([a, pv(2, RACK.x, RACK.z, 'b', 1)]).map((o) => o.t === 'hold' && o.id)).toEqual(['a', 'b'])
  })
  it('拿著球拍離開架子後再 grab：離太遠回 out_of_reach（放不掉）；在另一個架子旁可以放', () => {
    const f = new Badminton()
    const a = pv(1, RACK.x, RACK.z, 'a', 0)
    arm(f, a)
    expect(f.action({ ...a, z: RACK.z + 2 }, 'grab', 0)).toBe('out_of_reach')
    const other = BADMINTON.racks[1]!
    expect(f.action({ ...a, x: other.x, z: other.z }, 'grab', 0)).toBeNull()
    expect(f.step([a])).toEqual([{ t: 'hold', id: 'a', item: 0 }])
  })
  it('8 支共用池：第 9 個人 empty，有人放下之後拿得到', () => {
    const f = new Badminton()
    const ps = Array.from({ length: 9 }, (_, n) => pv(1 + (n % 2), RACK.x, RACK.z, `p${n}`, n))
    for (let n = 0; n < 8; n++) expect(f.action(ps[n]!, 'grab', 0), `p${n}`).toBeNull()
    expect(f.action(ps[8]!, 'grab', 0)).toBe('empty')
    f.step(ps)
    expect(f.action(ps[3]!, 'grab', 0)).toBeNull() // 放下
    expect(f.action(ps[8]!, 'grab', 0)).toBeNull() // 空出一支
    expect(f.step(ps).map((o) => o.t === 'hold' && [o.id, o.item])).toEqual([['p3', 0], ['p8', 1]])
    expect(f.action(ps[3]!, 'grab', 0)).toBe('empty') // p3 想拿回來，現在又滿了
  })
  it('持拍者不在 players 清單時下一步被移除：之後別人拿得到第 8 支，他自己回來也沒有拍', () => {
    const f = new Badminton()
    const ps = Array.from({ length: 9 }, (_, n) => pv(1, RACK.x, RACK.z, `p${n}`, n))
    for (let n = 0; n < 8; n++) f.action(ps[n]!, 'grab', 0)
    f.step(ps.slice(0, 8))
    expect(f.action(ps[8]!, 'grab', 0)).toBe('empty')
    f.step(ps.slice(1)) // p0 離場；這一步之後名單裡沒有他。其餘 7 人 + p8（尚未拿）
    expect(f.action(ps[8]!, 'grab', 0)).toBeNull()
    f.step(ps.slice(1))
    expect(f.action(ps[0]!, 'grab', 0)).toBe('empty') // 回來也得重新拿
    expect(f.action(ps[0]!, 'hit', RIGHT)).toBe('no_racket')
  })
  it('沒拍擊球回 no_racket（先於範圍與發球權檢查）', () => {
    const f = new Badminton()
    expect(f.action(pv(1, 3.5, 0.4, 'a', 0), 'hit', LEFT)).toBe('no_racket')
    expect(f.action(pv(2, 30, 30, 'b', 1), 'hit', LEFT)).toBe('no_racket')
  })
})

describe('Badminton 發球', () => {
  it('發球位置：球在發球位時不論 dir，龍隊持拍者在 1.6 公尺內就能發；超過發不到', () => {
    const { f, a } = setup()
    expect(f.action({ ...a, x: 3.5 + HIT_REACH + 0.01, z: 0 }, 'hit', LEFT)).toBe('out_of_reach')
    expect(f.action({ ...a, x: 3.5 + HIT_REACH - 0.01, z: 0 }, 'hit', LEFT)).toBeNull()
    expect(ball(f).frozen).toBe(false)
  })
  it('只有發球方能發：虎隊（非發球方）任何時候都打不到；480 步沒發，發球權換給虎隊（球移到 (−3.5, 1, 0)），龍隊反而打不到；再 480 步換回來', () => {
    const f = new Badminton()
    const a = A()
    const b = pv(2, -3.5, 0.4, 'b', 1)
    const a2 = pv(1, -3.5, -0.4, 'a', 0)
    arm(f, a, b) // 這裡已走 1 步
    for (let i = 1; i < SERVE_OPEN_STEPS - 1; i++) f.step([a, b])
    expect(f.action(pv(2, 3.5, 0.4, 'b', 1), 'hit', LEFT)).toBe('out_of_reach') // 第 479 步：球還在龍隊發球位，虎隊不是發球方
    expect(ball(f)).toMatchObject({ x: 3.5, y: 1, z: 0, frozen: true })
    f.step([a, b]) // 第 480 步
    expect(ball(f)).toMatchObject({ x: -3.5, y: 1, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
    expect(f.action(a2, 'hit', RIGHT)).toBe('out_of_reach') // 原發球方變成打不到
    for (let i = 0; i < SERVE_OPEN_STEPS - 1; i++) f.step([a, b])
    expect(ball(f).x).toBe(-3.5)
    f.step([a, b]) // 再 480 步：換回龍隊
    expect(ball(f)).toMatchObject({ x: 3.5, y: 1, z: 0, frozen: true })
    expect(f.action(b, 'hit', RIGHT)).toBe('out_of_reach')
    expect(f.action(A(), 'hit', LEFT)).toBeNull()
  })
  it('發球權交換要對方有人持拍：對方沒人拿拍時不換、球留在原位並重新倒數 480 步；之後對方有人拿拍，下一次倒數結束才換', () => {
    const f = new Badminton()
    const a = A()
    const b = pv(2, -3.5, 0.4, 'b', 1)
    arm(f, a) // 只有龍隊持拍（這裡已走 1 步）；虎隊 b 在場但沒拿拍
    for (let i = 1; i < SERVE_OPEN_STEPS; i++) f.step([a, b])
    expect(ball(f)).toMatchObject({ x: 3.5, y: 1, z: 0, frozen: true }) // 第 480 步：沒換
    for (let i = 0; i < SERVE_OPEN_STEPS - 1; i++) f.step([a, b])
    expect(ball(f).x).toBe(3.5) // 重新倒數的第 479 步，還是沒換
    expect(f.action(b, 'hit', RIGHT)).toBe('no_racket')
    // b 這時才去拿拍：下一次倒數結束（再 1 步）就換
    f.action({ ...b, x: RACK.x, z: RACK.z }, 'grab', 0)
    f.step([a, b]) // 第 960 步（沒有持拍者時已重新倒數）…… 倒數在這一步結束；b 的拍子此時還在佇列，但已在持拍名單裡
    expect(ball(f).x).toBe(-3.5)
    expect(f.action(b, 'hit', RIGHT)).toBeNull()
  })
  it('發球方還沒有人拿拍時倒數不開始（對方已持拍）；拿到拍才開始 480 步', () => {
    const f = new Badminton()
    const a = A()
    const b = pv(2, -3.5, 0.4, 'b', 1)
    f.action({ ...b, x: RACK.x, z: RACK.z }, 'grab', 0)
    for (let i = 0; i < SERVE_OPEN_STEPS * 2; i++) f.step([a, b])
    expect(ball(f)).toMatchObject({ x: 3.5, frozen: true })
    f.action({ ...a, x: RACK.x, z: RACK.z }, 'grab', 0)
    for (let i = 0; i < SERVE_OPEN_STEPS - 1; i++) f.step([a, b])
    expect(ball(f).x).toBe(3.5)
    f.step([a, b])
    expect(ball(f).x).toBe(-3.5)
  })
  it('發球方一直不拿拍：最多等 1800 步再倒數 480 步，就換給有拍的對方；發球方沒有隊員時不等', () => {
    const b = pv(2, -3.5, 0.4, 'b', 1)
    for (const [P, steps] of [[[A(), b], SERVE_ARM_STEPS + SERVE_OPEN_STEPS], [[b], SERVE_OPEN_STEPS]] as const) {
      const f = new Badminton()
      f.action({ ...b, x: RACK.x, z: RACK.z }, 'grab', 0)
      for (let i = 0; i < steps - 1; i++) f.step([...P])
      expect(ball(f).x).toBe(3.5)
      f.step([...P])
      expect(ball(f).x).toBe(-3.5)
    }
  })
  it('對方持拍者必須在 players 清單中：持拍者離場後倒數結束不換', () => {
    const f = new Badminton()
    const a = A()
    const b = pv(2, -3.5, 0.4, 'b', 1)
    arm(f, a, b)
    f.step([a]) // b 離場，從持拍名單移除
    for (let i = 0; i < SERVE_OPEN_STEPS; i++) f.step([a])
    expect(ball(f).x).toBe(3.5)
  })
  it('發球權換給虎隊後，虎隊可以發球；球飛向龍隊半場', () => {
    const f = new Badminton()
    const a = A()
    const b = pv(2, -3.5, 0.4, 'b', 1)
    arm(f, a, b)
    for (let i = 1; i < SERVE_OPEN_STEPS; i++) f.step([a, b])
    expect(f.action(b, 'hit', RIGHT)).toBeNull()
    expect(ball(f).vx).toBeGreaterThan(0)
    expect(untilScore(f, [a, b]).out).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
    expect(ball(f).x).toBeGreaterThan(0)
  })
  it('發球一律是挑球：初速一律是最大力 h22 v20（d 固定用 SHOT_FAR），不看 dir，直接朝對方半場中心', () => {
    const { f, a } = setup()
    serve(f, a, PI) // dir π：−z 方向
    const v = ball(f)
    const lift = shotSpeed('lift', SHOT_FAR, 1) // 發球一律用最大力（d 固定 SHOT_FAR），不看發球位離網多遠
    expect(lift).toEqual({ h: 22, v: 20 })
    expect(v.vy).toBe(lift.v)
    expect(Math.hypot(v.vx, v.vz)).toBeCloseTo(lift.h, 9)
    expect(v.vx).toBeCloseTo(-lift.h, 9)
    expect(v.vz).toBeCloseTo(0, 9)
    expect(v).toMatchObject({ x: 3.5, y: 1, z: 0, frozen: false })
  })
  it('龍隊發球的球飛過網、落在虎隊場內（rally，龍隊得分並記 by）；球最高約 4.6 公尺', () => {
    const { f, a, P } = setup()
    serve(f, a)
    let maxY = 0
    let crossedNet = false
    let px = ball(f).x
    let last = { ...ball(f) }
    let out: Outcome | null = null
    for (let i = 0; i < 300 && !out; i++) {
      last = { ...ball(f) }
      out = f.step(P).find((o) => o.t === 'score') ?? null
      maxY = Math.max(maxY, ball(f).y)
      if (px > 0 && ball(f).x <= 0) crossedNet = ball(f).y > 1.6
      px = ball(f).x
    }
    expect(crossedNet).toBe(true)
    expect(maxY).toBeGreaterThan(4)
    expect(out).toEqual({ t: 'score', side: 0, by: 'a', reason: 'rally' })
    expect(ball(f).x).toBeLessThan(-3)
    expect(ball(f).x).toBeGreaterThan(-BADMINTON.halfLength)
    // 落地前接近垂直：水平速度遠小於垂直速度
    expect(Math.hypot(last.vx, last.vz)).toBeLessThan(Math.abs(last.vy) * 0.3)
  })
})

describe('Badminton 擊球的種類與方向', () => {
  it('擊球點高度決定挑球／平抽／殺球（邊界：1.0 以下挑球、1.0～2.3 平抽、2.3 起殺球）', () => {
    expect(returnShot(0.5, RIGHT).v.vy).toBe(shotSpeed('lift', 3, 0.5).v)
    expect(returnShot(LIFT_Y - 0.001, RIGHT).v.vy).toBe(shotSpeed('lift', 3, LIFT_Y - 0.001).v)
    expect(returnShot(LIFT_Y, RIGHT).v.vy).toBe(shotSpeed('drive', 3, LIFT_Y).v)
    expect(returnShot(1.5, RIGHT).v.vy).toBe(shotSpeed('drive', 3, 1.5).v)
    expect(returnShot(SMASH_Y - 0.001, RIGHT).v.vy).toBe(shotSpeed('drive', 3, SMASH_Y - 0.001).v)
    expect(returnShot(SMASH_Y, RIGHT).v.vy).toBe(shotSpeed('smash', 3, SMASH_Y).v)
    expect(returnShot(2.6, RIGHT).v.vy).toBe(shotSpeed('smash', 3, 2.6).v)
  })
  it('正向出手：水平速度、垂直速度就是各招的 shotSpeed', () => {
    expect(returnShot(0.5, RIGHT).v.vx).toBeCloseTo(shotSpeed('lift', 3, 0.5).h, 9)
    expect(returnShot(1.5, RIGHT).v.vx).toBeCloseTo(shotSpeed('drive', 3, 1.5).h, 9)
    const s = returnShot(2.5, RIGHT).v
    expect(s.vx).toBeCloseTo(shotSpeed('smash', 3, 2.5).h, 9)
    expect(s.vy).toBeCloseTo(shotSpeed('smash', 3, 2.5).v, 9)
  })
  it('球從擊球點出發（位置不變）、離開凍結、持有者仍沒有', () => {
    const r = returnShot(1.5, RIGHT, -3, { z: 0.5 })
    expect(r.v).toMatchObject({ x: -3, y: 1.5, z: 0.5, frozen: false, holder: 0xff })
  })
  it('殺球不做瞄準輔助：斜向 28.6° 出手照著 dir 飛', () => {
    const v = returnShot(2.5, RIGHT + 0.5).v
    expect(v.vx).toBeCloseTo(shotSpeed('smash', 3, 2.5).h * Math.cos(0.5), 9)
    expect(v.vz).toBeCloseTo(-shotSpeed('smash', 3, 2.5).h * Math.sin(0.5), 9)
  })
  it('平抽與挑球有瞄準輔助：同樣斜向 28.6°，方向被往對方半場中心（+3.35, 0）拉', () => {
    for (const [y, shot] of [[1.5, shotSpeed('drive', 3, 1.5)], [0.5, shotSpeed('lift', 3, 0.5)]] as const) {
      const v = returnShot(y, RIGHT + 0.5).v
      const raw = Math.sin(0.5) // 沒輔助時 |vz| = h sin(0.5)
      expect(Math.hypot(v.vx, v.vz)).toBeCloseTo(shot.h, 9)
      expect(Math.abs(v.vz)).toBeLessThan(shot.h * raw)
      expect(v.vx).toBeGreaterThan(shot.h * Math.cos(0.5))
    }
  })
  it('出手方向與對方半場中心夾角超過 60° 時不輔助、60° 內才輔助', () => {
    const out = returnShot(1.5, RIGHT + 61 * DEG).v
    expect(out.vx).toBeCloseTo(shotSpeed('drive', 3, 1.5).h * Math.cos(61 * DEG), 9)
    expect(out.vz).toBeCloseTo(-shotSpeed('drive', 3, 1.5).h * Math.sin(61 * DEG), 9)
    const inside = returnShot(1.5, RIGHT + 59 * DEG).v
    expect(inside.vx).toBeGreaterThan(shotSpeed('drive', 3, 1.5).h * Math.cos(59 * DEG))
    expect(Math.abs(inside.vz)).toBeLessThan(shotSpeed('drive', 3, 1.5).h * Math.sin(59 * DEG))
  })
  it('龍隊的瞄準目標是 −x 側半場中心（對稱）', () => {
    const { f, a } = setup()
    serve(f, a) // 發球讓 last 是 a，換虎隊；為了讓龍隊回擊，先讓虎隊把球打回來
    put(f, -3, 1.5, 0)
    expect(f.action(B(-3, 0), 'hit', RIGHT)).toBeNull()
    put(f, 3, 1.5, 0.0)
    expect(f.action(pv(1, 3, 0, 'a', 0), 'hit', LEFT - 0.5)).toBeNull() // 偏 −z 側 28.6°
    const v = ball(f)
    expect(v.vx).toBeLessThan(-shotSpeed('drive', 3, 1.5).h * Math.cos(0.5)) // 往中心拉，x 分量變大
    expect(Math.abs(v.vz)).toBeLessThan(shotSpeed('drive', 3, 1.5).h * Math.sin(0.5))
  })
})

describe('Badminton 擊球範圍', () => {
  it('水平 1.6 公尺：1.59 打得到、1.61 打不到', () => {
    const { f, a } = setup()
    serve(f, a)
    put(f, -3, 1.5, 0)
    expect(f.action(pv(2, -3 - 1.61, 0, 'b', 1), 'hit', RIGHT)).toBe('out_of_reach')
    expect(f.action(pv(2, -3 - 1.59, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
  })
  it('高度 0.1～2.7：2.7 打得到、2.71 與 0.09 打不到', () => {
    for (const [y, want] of [[HIT_MIN_Y - 0.01, 'out_of_reach'], [HIT_MIN_Y, null], [HIT_MAX_Y, null], [HIT_MAX_Y + 0.01, 'out_of_reach']] as const) {
      const { f, a } = setup()
      serve(f, a)
      put(f, -3, y, 0)
      expect(f.action(pv(2, -3, 0, 'b', 1), 'hit', RIGHT), `y ${y}`).toBe(want)
    }
  })
  it('jumped 時高度上限放寬到 3.1', () => {
    for (const [y, jumped, want] of [
      [2.9, false, 'out_of_reach'],
      [2.9, true, null],
      [HIT_MAX_Y_JUMP, true, null],
      [HIT_MAX_Y_JUMP + 0.01, true, 'out_of_reach'],
      [2.9, undefined, 'out_of_reach'],
    ] as const) {
      const { f, a } = setup()
      serve(f, a)
      put(f, -3, y, 0)
      expect(f.action(pv(2, -3, 0, 'b', 1, jumped), 'hit', RIGHT), `y ${y} jumped ${jumped}`).toBe(want)
    }
  })
  it('延遲補償：球飛離範圍後，由新到舊第一個打得到的軌跡點出手，球從那一點出發', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, -3, 1.5, 0, 0, 3, 10)
    const track: Array<{ x: number; y: number; z: number }> = []
    for (let i = 0; i < 12; i++) {
      f.step(P)
      track.push({ x: ball(f).x, y: ball(f).y, z: ball(f).z })
    }
    const who = pv(2, -3, 0, 'b', 1)
    expect(Math.hypot(ball(f).x - who.x, ball(f).z - who.z)).toBeGreaterThan(HIT_REACH) // 現在的位置打不到
    const reachable = track.filter((q) => Math.hypot(q.x - who.x, q.z - who.z) <= HIT_REACH)
    expect(reachable.length).toBeGreaterThan(0)
    expect(f.action(who, 'hit', RIGHT)).toBeNull()
    const want = reachable[reachable.length - 1]!
    expect(ball(f)).toMatchObject(want)
    expect(ball(f).vy).toBe(shotSpeed(want.y < LIFT_Y ? 'lift' : 'drive', Math.abs(want.x), want.y).v)
  })
  it('延遲補償只保留最近 18 步：窗內沒有打得到的點就 out_of_reach', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, -3, 1.5, 0, 0, 3, 10)
    const track: Array<{ x: number; z: number }> = []
    const who = pv(2, -3, 0, 'b', 1)
    const reach = (q: { x: number; z: number }) => Math.hypot(q.x - who.x, q.z - who.z) <= HIT_REACH
    let lastGood = -1
    let firstFail = -1
    for (let n = 1; n <= 40; n++) {
      f.step(P)
      track.push({ x: ball(f).x, z: ball(f).z })
      if (reach(track[n - 1]!)) lastGood = n
      if (firstFail < 0 && !track.slice(-TRAIL_STEPS).some(reach)) {
        firstFail = n
        break
      }
    }
    expect(lastGood).toBeGreaterThan(0)
    expect(firstFail).toBe(lastGood + TRAIL_STEPS) // 最後一個打得到的點掉出窗外的那一步
    expect(f.action(who, 'hit', RIGHT)).toBe('out_of_reach')
  })
})

describe('Badminton 得分', () => {
  /** 龍隊 a 發球後，球被放在 (−3, 2.6, 0) 靜止（只受重力），讓同隊的人在不同的步數去碰。 */
  const afterServe = () => {
    const s = setup()
    const c = pv(1, -3, 0, 'c', 2)
    s.f.action({ ...c, x: RACK.x, z: RACK.z }, 'grab', 0) // c 另外拿一支（站在球的路徑上）
    s.f.step([...s.P, c])
    serve(s.f, s.a)
    put(s.f, -3, 2.6, 0)
    return { ...s, c, P3: [...s.P, c] }
  }
  it('同隊連擊（隊友）：擊球後第 29 步內回 out_of_reach（不失分、球不變），第 30 步起是 fault 且球不改向', () => {
    const { f, c, P3 } = afterServe()
    for (let i = 0; i < REHIT_GRACE_STEPS - 1; i++) expect(f.step(P3)).toEqual([])
    const before = { ...ball(f) }
    expect(f.action(c, 'hit', LEFT)).toBe('out_of_reach') // 第 29 步
    expect(ball(f)).toEqual(before)
    expect(f.step(P3)).toEqual([])
    expect(f.action(c, 'hit', LEFT)).toBeNull() // 第 30 步
    const after = { ...ball(f) }
    expect(f.step(P3)).toEqual([{ t: 'score', side: 1, reason: 'fault' }])
    expect(after.vx).toBeCloseTo(before.vx, 0) // 球沒有被打出去：沒有 hit 的初速
    expect(Math.abs(after.vx)).toBeLessThan(2)
  })
  it('同一個人連擊同理：第 29 步 out_of_reach、第 30 步 fault；虎隊連擊則龍隊得分', () => {
    const { f, a } = setup()
    serve(f, a)
    put(f, -3, 2.6, 0)
    const b = pv(2, -3, 0, 'b', 1)
    const P = [a, b]
    expect(f.action(b, 'hit', RIGHT)).toBeNull()
    put(f, -3, 2.6, 0)
    for (let i = 0; i < REHIT_GRACE_STEPS - 1; i++) f.step(P)
    expect(f.action(b, 'hit', RIGHT)).toBe('out_of_reach')
    f.step(P)
    expect(f.action(b, 'hit', RIGHT)).toBeNull()
    expect(f.step(P)).toEqual([{ t: 'score', side: 0, reason: 'fault' }])
  })
  it('寬限期的計時從上一次成功擊球起算：第 20 步仍在寬限期內', () => {
    const { f, a } = setup()
    serve(f, a)
    put(f, -3, 2.6, 0)
    const b = pv(2, -3, 0, 'b', 1)
    f.action(b, 'hit', RIGHT) // b 的擊球歸零計時
    put(f, -3, 2.6, 0)
    for (let i = 0; i < 20; i++) f.step([a, b])
    expect(f.action(b, 'hit', RIGHT)).toBe('out_of_reach')
    expect(f.step([a, b])).toEqual([]) // 被拒絕的擊球沒有排入失分
  })
  it('對方隊在寬限期內照常能打（不受影響）', () => {
    const { f, a, b, P } = setup()
    serve(f, a)
    put(f, -3, 2.6, 0)
    expect(f.action(pv(2, -3, 0, 'b', 1), 'hit', RIGHT)).toBeNull() // 虎隊擊球
    put(f, 3, 2.6, 0)
    f.step(P)
    expect(f.action(pv(1, 3, 0, 'a', 0), 'hit', LEFT)).toBeNull() // 龍隊 1 步後就能回擊
    expect(ball(f).vx).toBeLessThan(0)
    expect(b.id).toBe('b')
  })
  it('發球不受寬限期影響：得分後的下一次發球隨時可發', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, 3, 0.2, 1, 0, -3, 0)
    untilScore(f, P)
    for (let i = 0; i < DEAD_STEPS; i++) f.step(P)
    expect(f.action(pv(2, -3.5, 0.4, 'b', 1), 'hit', RIGHT)).toBeNull()
  })
  it('發球不算連擊：發球後換虎隊擊球也不是 fault', () => {
    const { f, a } = setup()
    serve(f, a)
    put(f, -3, 1.5, 0)
    expect(f.action(pv(2, -3, 0, 'b', 1), 'hit', RIGHT)).toBeNull()
    expect(f.step([a, B(-3, 0)])).toEqual([])
  })
  it('落在對方場內：另一隊得分 rally；by 只在最後擊球者是得分方時才有', () => {
    // 龍隊擊球、落在虎隊半場 → 龍隊得分且 by = a
    const g = setup()
    serve(g.f, g.a)
    put(g.f, -3, 0.2, 1, 0, -3, 0)
    expect(untilScore(g.f, g.P).out).toEqual({ t: 'score', side: 0, by: 'a', reason: 'rally' })
    // 龍隊擊球、落回龍隊半場 → 虎隊得分，沒有 by
    const h = setup()
    serve(h.f, h.a)
    put(h.f, 3, 0.2, 1, 0, -3, 0)
    expect(untilScore(h.f, h.P).out).toEqual({ t: 'score', side: 1, reason: 'rally' })
    // 虎隊擊球、落在龍隊半場 → 虎隊得分且 by = b
    const k = setup()
    serve(k.f, k.a)
    put(k.f, -3, 1.5, 0)
    k.f.action(B(-3, 0), 'hit', RIGHT)
    put(k.f, 3, 0.2, 1, 0, -3, 0)
    expect(untilScore(k.f, k.P).out).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
    // 虎隊擊球、落回虎隊半場 → 龍隊得分，沒有 by
    const m = setup()
    serve(m.f, m.a)
    put(m.f, -3, 1.5, 0)
    m.f.action(B(-3, 0), 'hit', RIGHT)
    put(m.f, -3, 0.2, 1, 0, -3, 0)
    expect(untilScore(m.f, m.P).out).toEqual({ t: 'score', side: 0, reason: 'rally' })
  })
  it('邊線邊界：落在 x = ±6.7、z = ±3.05 內算場內，外面算 out', () => {
    for (const [x, z, inside] of [
      [-6.69, 0, true],
      [-6.72, 0, false],
      [-3, 3.04, true],
      [-3, 3.07, false],
      [-3, -3.07, false],
      [-3, -3.04, true],
    ] as const) {
      const { f, a, P } = setup()
      serve(f, a)
      put(f, x, 0.2, z, 0, -3, 0)
      const out = untilScore(f, P).out
      expect(out, `${x}, ${z}`).toEqual(inside ? { t: 'score', side: 0, by: 'a', reason: 'rally' } : { t: 'score', side: 1, reason: 'out' })
    }
  })
  it('落在場外：最後擊球那一隊失分 out（龍隊擊球 → 虎隊得分，虎隊擊球 → 龍隊得分），沒有 by', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, 8, 0.2, 0, 0, -3, 0)
    expect(untilScore(f, P).out).toEqual({ t: 'score', side: 1, reason: 'out' })
    const g = setup()
    serve(g.f, g.a)
    put(g.f, -3, 1.5, 0)
    g.f.action(B(-3, 0), 'hit', RIGHT)
    put(g.f, 3, 0.2, 5, 0, -3, 0)
    expect(untilScore(g.f, g.P).out).toEqual({ t: 'score', side: 0, reason: 'out' })
  })
  it('撞網：球留在擊球那一側，落回自己這邊算對方得分', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, 0.5, 1.2, 0, -8, 0, 0) // 龍隊的球橫著打向網
    expect(untilScore(f, P).out).toEqual({ t: 'score', side: 1, reason: 'rally' })
    expect(ball(f).x).toBeGreaterThan(0)
  })
  it('得分後 120 步內擊球 out_of_reach；第 120 步之後球懸在得分方的發球位（凍結）', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, 3, 0.2, 1, 0, -3, 0) // 龍隊的球落回龍隊半場：虎隊得分
    expect(untilScore(f, P).out).toMatchObject({ side: 1 })
    const near = pv(1, ball(f).x, ball(f).z, 'a', 0)
    for (let i = 1; i < DEAD_STEPS; i++) {
      expect(f.action(near, 'hit', LEFT), `step ${i}`).toBe('out_of_reach')
      expect(f.step(P)).toEqual([])
      expect(ball(f).frozen).toBe(false)
    }
    f.step(P)
    expect(ball(f)).toMatchObject({ x: -3.5, y: 1, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
  })
  it('得分後發球權在得分方：龍隊得分 → 龍隊發球（球在 +3.5）；虎隊得分 → 球在 −3.5，龍隊要等 480 步', () => {
    const w = setup()
    serve(w.f, w.a)
    put(w.f, -3, 0.2, 1, 0, -3, 0)
    untilScore(w.f, w.P)
    for (let i = 0; i < DEAD_STEPS; i++) w.f.step(w.P)
    expect(ball(w.f)).toMatchObject({ x: 3.5, y: 1, frozen: true })
    const { f, a, b, P } = setup()
    serve(f, a)
    put(f, 3, 0.2, 1, 0, -3, 0)
    untilScore(f, P)
    for (let i = 0; i < DEAD_STEPS; i++) f.step(P)
    expect(f.action(pv(1, -3.5, 0.4, 'a', 0), 'hit', RIGHT)).toBe('out_of_reach')
    expect(f.action(pv(2, -3.5, 0.4, 'b', 1), 'hit', RIGHT)).toBeNull()
    expect(a.id).toBe('a')
    expect(b.id).toBe('b')
  })
  it('hold 與得分同一步回報時，hold 在前', () => {
    const { f, a, P } = setup()
    serve(f, a)
    put(f, 3, 0.2, 1, 0, -3, 0)
    const c = pv(1, RACK.x, RACK.z, 'c', 2)
    f.action(c, 'grab', 0)
    const out: Outcome[] = []
    for (let i = 0; i < 40 && !out.some((o) => o.t === 'score'); i++) out.push(...f.step([...P, c]))
    expect(out.map((o) => o.t)).toEqual(['hold', 'score'])
  })
})

describe('shotSpeed', () => {
  const kinds: ShotKind[] = ['lift', 'drive', 'smash']
  it('離網距離 d 夾在 0～6：d 為負等於 0、大於 6 等於 6（三種球）', () => {
    for (const k of kinds) {
      expect(shotSpeed(k, -2, 1.5)).toEqual(shotSpeed(k, 0, 1.5))
      expect(shotSpeed(k, 10, 1.5)).toEqual(shotSpeed(k, SHOT_FAR, 1.5))
      expect(shotSpeed(k, 6.6, 1.5)).toEqual(shotSpeed(k, 6, 1.5))
      expect(shotSpeed(k, 3, 1.5).h).toBeGreaterThan(shotSpeed(k, 0, 1.5).h)
      expect(shotSpeed(k, 3, 1.5).h).toBeLessThan(shotSpeed(k, 6, 1.5).h)
    }
  })
  it('挑球：d = 0 → (6, 17)、d = 3 → (14, 18.5)、d ≥ 6 → (22, 20)；與高度無關', () => {
    expect(shotSpeed('lift', 0, 0.5)).toEqual({ h: 6, v: 17 })
    expect(shotSpeed('lift', 3, 0.5)).toEqual({ h: 14, v: 18.5 })
    expect(shotSpeed('lift', 6, 0.5)).toEqual({ h: 22, v: 20 })
    expect(shotSpeed('lift', 3, 0.1)).toEqual(shotSpeed('lift', 3, 0.99))
  })
  it('平抽：低於 1.8 往上帶，low 夾在 0～1（0.8 以下與 1.8 以上不再變）', () => {
    expect(shotSpeed('drive', 0, 1.8)).toEqual({ h: 11, v: 3 })
    expect(shotSpeed('drive', 6, 1.8)).toEqual({ h: 21, v: 5.5 })
    expect(shotSpeed('drive', 0, 1.3).v).toBeCloseTo(6.5, 12)
    expect(shotSpeed('drive', 0, 0.8).v).toBeCloseTo(10, 12)
    expect(shotSpeed('drive', 0, 0.2).v).toBeCloseTo(10, 12) // low 夾在 1
    expect(shotSpeed('drive', 0, 2.2).v).toBeCloseTo(3, 12) // low 夾在 0
    expect(shotSpeed('drive', 3, 1.3)).toEqual({ h: 16, v: 3 + 1.25 + 3.5 })
  })
  it('殺球：reach 夾在 0～0.5（2.7 以上為 0，2.2 以下為 0.5）；網前往下壓、後場接近平飛', () => {
    expect(shotSpeed('smash', 0, 2.7)).toEqual({ h: 18, v: -7 })
    expect(shotSpeed('smash', 6, 2.7)).toEqual({ h: 25, v: 2 })
    expect(shotSpeed('smash', 3, 2.7)).toEqual({ h: 21.5, v: -2.5 })
    expect(shotSpeed('smash', 0, 2.2).v).toBeCloseTo(-5.5, 12)
    expect(shotSpeed('smash', 0, 1.0).v).toBeCloseTo(-5.5, 12) // reach 夾在 0.5
    expect(shotSpeed('smash', 0, 3.1).v).toBeCloseTo(-7, 12) // reach 夾在 0
  })
})

describe('Badminton 過網回歸（含網的 BADMINTON_COURT，正對網出手）', () => {
  const heights: Record<ShotKind, number[]> = { lift: [0.2, 0.6, 0.99], drive: [1.0, 1.3, 1.7, 2.2], smash: [2.3, 2.7, 3.1] }
  for (const kind of ['lift', 'drive', 'smash'] as const) {
    for (const y of heights[kind]) {
      it(`${kind} 擊球點高 ${y}：離網 1.5、3、4.5、6、6.6 公尺都過網並落在對方場內（0 < x ≤ 6.7）`, () => {
        for (const d of [1.5, 3, 4.5, 6, 6.6]) {
          const { f, a, b, P } = setup()
          serve(f, a)
          put(f, -d, y, 0)
          const jumped = y > HIT_MAX_Y
          expect(f.action({ ...b, x: -d, z: 0, jumped }, 'hit', RIGHT), `d ${d}`).toBeNull()
          let px = -d
          let cross = Infinity
          let out: Outcome | null = null
          for (let i = 0; i < 500 && !out; i++) {
            out = f.step(P).find((o) => o.t === 'score') ?? null
            if (px < 0 && ball(f).x >= 0) cross = ball(f).y
            px = ball(f).x
          }
          expect(out, `d ${d}`).toEqual({ t: 'score', side: 1, by: 'b', reason: 'rally' })
          expect(cross, `d ${d} 過網高度`).toBeGreaterThan(1.54 + SHUTTLE.radius)
          expect(ball(f).x, `d ${d} 落點`).toBeGreaterThan(0)
          expect(ball(f).x, `d ${d} 落點`).toBeLessThanOrEqual(BADMINTON.halfLength)
        }
      })
    }
  }
})

describe('Badminton 手感', () => {
  it('殺球從網前（−1.5 公尺、高 2.5）打出：過網、落在對方場內', () => {
    const { f, P } = (() => {
      const s = setup()
      serve(s.f, s.a)
      put(s.f, -1.5, 2.5, 0)
      s.f.action(pv(2, -1.5, 0, 'b', 1), 'hit', RIGHT)
      return s
    })()
    const out = untilScore(f, P).out
    expect(out).toMatchObject({ side: 1, reason: 'rally', by: 'b' })
    expect(ball(f).x).toBeGreaterThan(0)
    expect(ball(f).x).toBeLessThan(BADMINTON.halfLength)
  })
  it('挑球的最高點約 4 公尺以上、落地前接近垂直', () => {
    const { f, P } = (() => {
      const s = setup()
      serve(s.f, s.a)
      put(s.f, -4, 0.5, 0)
      s.f.action(pv(2, -4, 0, 'b', 1), 'hit', RIGHT)
      return s
    })()
    let maxY = 0
    let last = { ...ball(f) }
    for (let i = 0; i < 300; i++) {
      last = { ...ball(f) }
      maxY = Math.max(maxY, ball(f).y)
      if (f.step(P).some((o) => o.t === 'score')) break
    }
    expect(maxY).toBeGreaterThan(4)
    expect(Math.hypot(last.vx, last.vz)).toBeLessThan(Math.abs(last.vy) * 0.3)
  })
})

describe('共用固定資料 badminton-script.json', () => {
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
  type Result = { step: number } & ({ t: 'score'; side: number; by: string | null; reason: string } | { t: 'hold'; id: string; item: number })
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
  const FIXTURE = new URL('../../../../../server/tests/badminton-script.json', import.meta.url)
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; cases: Case[] }

  /** 重播規則寫在檔案的 _comment，Rust 照同一套做。 */
  const play = (c: Case): Expected => {
    let players = c.players.map((p) => ({ ...p }))
    const f = new Badminton()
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
        if (o.t !== 'hold' && o.t !== 'score') continue
        outcomes.push(o.t === 'hold' ? { step, t: 'hold', id: o.id, item: o.item } : { step, t: 'score', side: o.side, by: o.by ?? null, reason: o.reason })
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
  it('至少 12 個案例，每個都有預期結果', () => {
    expect(file.cases.length).toBeGreaterThanOrEqual(12)
    for (const c of file.cases) expect(c.expected, c.name).toBeDefined()
  })
  it('涵蓋的結果種類：hold 兩種、得分的各種原因與兩隊、有 by 與沒有 by', () => {
    const all = file.cases.flatMap((c) => c.expected!.outcomes)
    expect(new Set(all.filter((o) => o.t === 'hold').map((o) => (o as { item: number }).item))).toEqual(new Set([0, 1]))
    const scores = all.filter((o): o is Extract<Result, { t: 'score' }> => o.t === 'score')
    expect(new Set(scores.map((o) => o.reason))).toEqual(new Set(['rally', 'fault', 'out']))
    expect(new Set(scores.map((o) => o.side))).toEqual(new Set([0, 1]))
    expect(scores.some((o) => o.by !== null)).toBe(true)
    expect(scores.some((o) => o.by === null && o.reason === 'rally')).toBe(true)
    const acks = new Set(file.cases.flatMap((c) => c.expected!.acks))
    for (const r of ['no_team', 'wrong_sport', 'out_of_reach', 'empty', 'no_racket']) expect(acks.has(r), r).toBe(true)
    expect(file.cases.some((c) => c.players.some((p) => p.jumped))).toBe(false) // jumped 由 script 的 set 給
    expect(file.cases.some((c) => c.script.some((s) => s.remove))).toBe(true)
    expect(file.cases.some((c) => c.script.some((s) => s.set?.some((p) => p.jumped)))).toBe(true)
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
