/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BALL_DT, stepBall } from '../ball'
import { DODGEBALL, DODGEBALL_COURT } from '../courts'
import {
  BODY_H,
  BODY_R,
  COUNTDOWN_STEPS,
  DODGEBALL_BALL,
  DROP_SPEED,
  Dodgeball,
  GOAL_MAX,
  GOAL_PER_DEFENDER,
  GRAB_MAX_Y,
  GRAB_REACH,
  HIT_BOUNCE,
  HIT_UP,
  HOLD_MAX_STEPS,
  HOLD_Y,
  ITEM_DODGEBALL,
  JUMP_LIFT,
  OUT_STEPS,
  PROTECT_STEPS,
  RELEASE_AHEAD,
  ROUND_MAX_STEPS,
  STUCK_STEPS,
  THROW_H,
  THROW_V,
  THROW_Y,
  TIE_MS,
  inInner,
  winnerOf,
} from './dodgeball'
import type { Outcome, PlayerView } from './types'


const PX = Math.PI / 2
const R = DODGEBALL_BALL.radius
const pv = (id: string, n: number, x: number, z: number, team: number, extra: Partial<PlayerView> = {}): PlayerView => ({ id, n, x, z, vx: 0, vz: 0, team, ...extra })
/** 龍隊進攻方 a（站在 1 號球旁）、虎隊防守方 d（站在內場中央）、龍隊隊友 b（站在 0 號球旁）、觀戰者 o。 */
const A = (x = -7.5, z = 0, extra: Partial<PlayerView> = {}) => pv('a', 0, x, z, 1, extra)
const D = (x = 0, z = 0, extra: Partial<PlayerView> = {}) => pv('d', 1, x, z, 2, extra)
const B = (x = 7.5, z = 0) => pv('b', 2, x, z, 1)
const O = (x = -3, z = -9) => pv('o', 3, x, z, 0)

/** 規則的內部狀態（測試用，與實作的欄位同名）。 */
interface Priv {
  meta: Array<{ holder: string | null; heldSteps: number; flying: { by: string; team: number; outside: boolean } | null; idle: number }>
  hits: number
  goal: number
  phase: string
  protect: Map<string, number>
  outside: Map<string, number>
}
const priv = (f: Dodgeball) => f as unknown as Priv
const run = (f: Dodgeball, P: PlayerView[], k: number): Outcome[] => {
  const all: Outcome[] = []
  for (let i = 0; i < k; i++) all.push(...f.step(P))
  return all
}
/** 倒數跑完（第 180 次 step 轉 live，那一步已經算過一次出界計步）。 */
const live = (P: PlayerView[]): Dodgeball => {
  const f = new Dodgeball()
  run(f, P, COUNTDOWN_STEPS)
  return f
}
const put = (f: Dodgeball, i: number, x: number, y: number, z: number, vx = 0, vy = 0, vz = 0) => Object.assign(f.balls[i]!, { x, y, z, vx, vy, vz })
type Flying = { by: string; team: number; outside: boolean }
/** 把一顆靜止的球放成「飛行中」（預設：龍隊的人在外場丟出來的）。 */
const fly = (f: Dodgeball, i: number, x: number, y: number, z: number, flying: Flying = { by: 'a', team: 1, outside: true }) => {
  put(f, i, x, y, z)
  priv(f).meta[i]!.flying = flying
}
const scores = (o: Outcome[]) => o.filter((x): x is Extract<Outcome, { t: 'score' }> => x.t === 'score')
const rounds = (o: Outcome[]) => o.filter((x): x is Extract<Outcome, { t: 'round' }> => x.t === 'round')

describe('winnerOf', () => {
  const done = (ms: number, goal: number, hits = goal) => ({ ms, goal, hits })
  it('兩隊都完成：平均每次命中用時短的贏（目標不同也比平均）', () => {
    expect(winnerOf(done(10000, 10), done(15000, 20))).toBe(1) // 1000 對 750
    expect(winnerOf(done(15000, 20), done(10000, 10))).toBe(0)
    expect(winnerOf(done(9000, 10), done(30000, 30))).toBe(0) // 900 對 1000
  })
  it('平均相差不到 10 毫秒平手，剛好 10 毫秒不算（嚴格小於）', () => {
    expect(winnerOf(done(1000, 10), done(1099, 10))).toBe(2) // 100 對 109.9
    expect(winnerOf(done(1000, 10), done(1100, 10))).toBe(0) // 100 對 110
    expect(winnerOf(done(1100, 10), done(1000, 10))).toBe(1)
    expect(winnerOf(done(1100, 10), done(1001, 10))).toBe(2)
    expect(TIE_MS).toBe(10)
  })
  it('目標不同時的平手：3000 毫秒 30 次與 2000 毫秒 20 次的平均都是 100', () => {
    expect(winnerOf(done(3000, 30), done(2000, 20))).toBe(2)
    expect(winnerOf(done(3000, 30), done(2000, 10))).toBe(0) // 100 對 200
  })
  it('完全一樣是平手', () => {
    expect(winnerOf(done(5000, 10), done(5000, 10))).toBe(2)
  })
  it('只有一隊完成：完成的贏，不管用時', () => {
    expect(winnerOf(done(500000, 10), done(600000, 10, 9))).toBe(0)
    expect(winnerOf(done(600000, 10, 9), done(500000, 10))).toBe(1)
    expect(winnerOf(done(600000, 10, 0), done(1000, 10))).toBe(1)
  })
  it('都沒完成：比命中率（命中數 ÷ 目標，交叉相乘），一樣平手', () => {
    expect(winnerOf(done(600000, 10, 5), done(600000, 10, 4))).toBe(0)
    expect(winnerOf(done(600000, 10, 3), done(600000, 20, 12))).toBe(1) // 0.3 對 0.6
    expect(winnerOf(done(600000, 10, 3), done(600000, 30, 9))).toBe(2) // 0.3 對 0.3
    expect(winnerOf(done(600000, 10, 0), done(600000, 20, 0))).toBe(2)
  })
})

describe('inInner：內場 |x| ≤ 6、|z| ≤ 4（含線上）', () => {
  it('邊界含線上，剛過就不算', () => {
    expect(DODGEBALL).toMatchObject({ halfLength: 6, halfWidth: 4 })
    for (const [x, z] of [[0, 0], [6, 4], [-6, -4], [6, -4], [-6, 4], [6, 0], [0, -4]]) expect(inInner(x!, z!), `${x},${z}`).toBe(true)
    for (const [x, z] of [[6.0001, 0], [-6.0001, 0], [0, 4.0001], [0, -4.0001], [6.0001, 4.0001], [7.5, 0]]) expect(inInner(x!, z!), `${x},${z}`).toBe(false)
  })
})

describe('開始條件與初始狀態', () => {
  it('canStart：兩隊都至少有一人才行（只有觀戰、只有一隊都是 need_teams）', () => {
    expect(Dodgeball.canStart([A(), D()])).toBeNull()
    expect(Dodgeball.canStart([A(), B(), D(), O()])).toBeNull()
    expect(Dodgeball.canStart([])).toBe('need_teams')
    expect(Dodgeball.canStart([A(), B()])).toBe('need_teams')
    expect(Dodgeball.canStart([D()])).toBe('need_teams')
    expect(Dodgeball.canStart([A(), O()])).toBe('need_teams')
  })
  it('一開始：第 1 輪、龍隊進攻、倒數 3000 毫秒；兩顆球在內場兩端外面、靜止、沒人持有', () => {
    const f = new Dodgeball()
    expect(f.round()).toEqual({ no: 1, attack: 0, phase: 'countdown', countdownMs: 3000, hits: 0, goal: 0, elapsedMs: 0, times: [null, null], goals: [null, null] })
    expect(f.balls).toEqual([
      { id: 0, x: DODGEBALL.ballX, y: R, z: 0, vx: 0, vy: 0, vz: 0, frozen: false, holder: 0xff },
      { id: 1, x: -DODGEBALL.ballX, y: R, z: 0, vx: 0, vy: 0, vz: 0, frozen: false, holder: 0xff },
    ])
  })
  it('round() 回傳新物件，外面改了不影響規則', () => {
    const f = new Dodgeball()
    f.round().times[0] = 5
    expect(f.round().times).toEqual([null, null])
  })
})

describe('毫秒換算與階段', () => {
  it('倒數的毫秒 = floor(剩餘步數 × 50 / 3)：179 步 2983、178 步 2966、2 步 33、1 步 16', () => {
    const f = new Dodgeball()
    const P = [A(), D()]
    run(f, P, 1)
    expect(f.round().countdownMs).toBe(2983)
    run(f, P, 1)
    expect(f.round().countdownMs).toBe(2966)
    run(f, P, 176)
    expect(f.round().countdownMs).toBe(33)
    run(f, P, 1)
    expect(f.round().countdownMs).toBe(16)
    expect(run(f, P, 1)).toEqual([expect.objectContaining({ t: 'round', phase: 'live', countdownMs: 0, goal: 10 })])
  })
  it('計時中的 elapsedMs：1 步 16、2 步 33、3 步 50', () => {
    const P = [A(), D()]
    const f = live(P)
    const ms: number[] = []
    for (let i = 0; i < 3; i++) {
      run(f, P, 1)
      ms.push(f.round().elapsedMs)
    }
    expect(ms).toEqual([16, 33, 50])
  })
  it('目標：1、2、3、4、7 位防守方 → 10、20、30、30、30（以倒數結束那一步的人數）；之後增減不變', () => {
    const mk = (k: number) => Array.from({ length: k }, (_, i) => pv('d' + i, 10 + i, 0, 0, 2))
    for (const [k, g] of [[1, 10], [2, 20], [3, 30], [4, 30], [7, 30]] as const) {
      const f = live([A(), ...mk(k)])
      expect(f.round().goal, `${k} 人`).toBe(g)
      run(f, [A(), ...mk(k + 3)], 100)
      expect(f.round().goal).toBe(g)
    }
    expect(GOAL_PER_DEFENDER).toBe(10)
    expect(GOAL_MAX).toBe(30)
  })
  it('階段不變時 step 不回報 round', () => {
    const f = live([A(), D()])
    expect(rounds(run(f, [A(), D()], 200))).toEqual([])
  })
})

describe('撿球', () => {
  const who = () => A(0, 0)
  const setup = () => live([who(), D(0, 0)])
  it('撿最近的一顆，球貼在身上（高 0.9、速度同他、holder 是他的短編號）並在下一步回報 hold 3', () => {
    const f = setup()
    put(f, 0, 0.8, R, 0)
    put(f, 1, 0, R, -0.5)
    expect(f.action(A(0, 0, { vx: 2, vz: 1 }), 'grab', 0)).toBeNull()
    expect(f.balls[1]).toMatchObject({ x: 0, y: HOLD_Y, z: 0, vx: 2, vy: 0, vz: 1, holder: 0 })
    expect(f.balls[0]!.holder).toBe(0xff)
    expect(f.step([who(), D()]).filter((o) => o.t === 'hold')).toEqual([{ t: 'hold', id: 'a', item: ITEM_DODGEBALL }])
  })
  it('一樣近取球號小的；已被別人拿著的不算（改拿另一顆）', () => {
    const f = setup()
    put(f, 0, 1, R, 0)
    put(f, 1, -1, R, 0)
    expect(f.action(who(), 'grab', 0)).toBeNull()
    expect(f.balls[0]!.holder).toBe(0)
    expect(f.balls[1]!.holder).toBe(0xff)
    const g = setup()
    put(g, 0, 1, R, 0)
    put(g, 1, 1.1, R, 0)
    expect(g.action(who(), 'grab', 0)).toBeNull() // 0 號較近
    expect(g.action(pv('b', 2, 0.5, 0, 1), 'grab', 0)).toBeNull() // 0 號被拿走了，只剩 1 號
    expect(g.balls[1]!.holder).toBe(2)
  })
  it('離球水平距離剛好 1.2 撿得到（等號含），再遠一點撿不到；斜著量是水平距離', () => {
    const f = setup()
    put(f, 0, GRAB_REACH, R, 0)
    put(f, 1, 50, R, 50)
    expect(f.action(who(), 'grab', 0)).toBeNull()
    const g = setup()
    put(g, 0, GRAB_REACH + 1e-9, R, 0)
    put(g, 1, 50, R, 50)
    expect(g.action(who(), 'grab', 0)).toBe('out_of_reach')
    const h = setup()
    put(h, 0, 0.9, R, 0.9) // 水平 1.27
    put(h, 1, 50, R, 50)
    expect(h.action(who(), 'grab', 0)).toBe('out_of_reach')
  })
  it('球高剛好 1.6 撿不到（< 1.6 才行），1.59 撿得到', () => {
    const f = setup()
    put(f, 0, 0.5, GRAB_MAX_Y, 0)
    put(f, 1, 50, R, 50)
    expect(f.action(who(), 'grab', 0)).toBe('out_of_reach')
    put(f, 0, 0.5, GRAB_MAX_Y - 0.01, 0)
    expect(f.action(who(), 'grab', 0)).toBeNull()
  })
  it('撿起來的球不再是飛行中，閒置計步與持球計步歸零', () => {
    const f = setup()
    fly(f, 0, 0.5, 1, 0)
    priv(f).meta[0]!.idle = 1000
    expect(f.action(who(), 'grab', 0)).toBeNull()
    expect(priv(f).meta[0]).toMatchObject({ holder: 'a', flying: null, idle: 0, heldSteps: 0 })
  })
  it('拒絕原因：名稱不對 wrong_sport、沒隊伍 no_team、防守方 not_attacking、沒球丟 no_ball、已持球再撿 out_of_reach', () => {
    const f = setup()
    expect(f.action(O(), 'kick', 0)).toBe('wrong_sport')
    expect(f.action(O(), 'grab', 0)).toBe('no_team')
    expect(f.action(O(), 'shoot', 0)).toBe('no_team')
    expect(f.action(D(), 'grab', 0)).toBe('not_attacking')
    expect(f.action(D(), 'shoot', 0)).toBe('no_ball')
    expect(f.action(who(), 'shoot', 0)).toBe('no_ball')
    put(f, 0, 0.5, R, 0)
    expect(f.action(who(), 'grab', 0)).toBeNull()
    expect(f.action(who(), 'grab', 0)).toBe('out_of_reach')
  })
})

describe('持球與丟球', () => {
  it('球跟著持球者（高 0.9、速度同他），每步更新', () => {
    const f = live([A(), D()])
    expect(f.action(A(), 'grab', 0)).toBeNull()
    f.step([A(-8, 1, { vx: 1.5, vz: -0.5 }), D()])
    expect(f.balls[1]).toMatchObject({ x: -8, y: HOLD_Y, z: 1, vx: 1.5, vy: 0, vz: -0.5, holder: 0 })
  })
  it('持球滿 600 次 step 放手（第 599 次還在手上）：hold 0、以 1 m/s 往遠離中心的方向滾', () => {
    const P = [A(), D()]
    const f = live(P)
    expect(f.action(P[0]!, 'grab', 0)).toBeNull()
    expect(run(f, P, HOLD_MAX_STEPS - 1).filter((o) => o.t === 'hold')).toEqual([{ t: 'hold', id: 'a', item: ITEM_DODGEBALL }])
    expect(f.balls[1]!.holder).toBe(0)
    expect(run(f, P, 1)).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect(f.balls[1]).toMatchObject({ holder: 0xff, vx: -DROP_SPEED, vy: 0, vz: 0 })
  })
  it('持球者離場：不回報 hold，球從最後的位置往場外（離中心 (0, 0) 的方向）滾', () => {
    const f = live([A(3, 4), B(), D()])
    put(f, 1, 3, R, 4)
    expect(f.action(A(3, 4), 'grab', 0)).toBeNull()
    f.step([A(3, 4), B(), D()]) // 先把撿起的 hold 3 回報掉
    expect(f.step([B(), D()])).toEqual([])
    expect(f.balls[1]!.holder).toBe(0xff)
    expect(f.balls[1]!.vx).toBeCloseTo(0.6 * DROP_SPEED, 9)
    expect(f.balls[1]!.vz).toBeCloseTo(0.8 * DROP_SPEED, 9)
    expect(f.action(pv('b', 2, 3, 4, 1), 'grab', 0)).toBeNull() // 可以被別人撿
  })
  it('剛好在場地中心放手：vx = +1、vz = 0（避免除以零）', () => {
    const f = live([A(0, 0), B(), D(2, 2)])
    put(f, 1, 0, R, 0)
    expect(f.action(A(0, 0), 'grab', 0)).toBeNull()
    f.step([B(), D(2, 2)])
    expect(f.balls[1]).toMatchObject({ holder: 0xff, vx: DROP_SPEED, vy: 0, vz: 0 })
  })
  it('持球者換隊（變觀戰或變防守方）：放手並回報 hold 0', () => {
    for (const team of [0, 2]) {
      const f = live([A(), B(), D()])
      f.action(A(), 'grab', 0)
      f.step([A(), B(), D()])
      const out = f.step([pv('a', 0, -7.5, 0, team), B(), D()])
      expect(out.filter((o) => o.t === 'hold'), `team ${team}`).toEqual([{ t: 'hold', id: 'a', item: 0 }])
      expect(f.balls[1]!.holder).toBe(0xff)
    }
  })
  it('丟球：出手點在前方 0.3 公尺、高 1.2、水平 13 沿 dir、垂直 2.5，下一步回報 hold 0；dir 0 是 +z', () => {
    const f = live([A(), D()])
    f.action(A(), 'grab', 0)
    f.step([A(), D()])
    expect(f.action(A(), 'shoot', PX)).toBeNull()
    expect(f.balls[1]).toMatchObject({ x: -7.5 + RELEASE_AHEAD, y: THROW_Y, vx: THROW_H, vy: THROW_V, holder: 0xff })
    expect(f.balls[1]!.vz).toBeCloseTo(0, 9)
    expect(f.step([A(), D()]).filter((o) => o.t === 'hold')).toEqual([{ t: 'hold', id: 'a', item: 0 }])
    expect(priv(f).meta[1]!.flying).toEqual({ by: 'a', team: 1, outside: true })
    const g = live([A(), D()])
    g.action(A(), 'grab', 0)
    expect(g.action(A(), 'shoot', 0)).toBeNull()
    expect(g.balls[1]).toMatchObject({ x: -7.5, z: RELEASE_AHEAD, vx: 0, vz: THROW_H })
  })
  it('出手時站在內場（含線上）記成不在外場', () => {
    for (const x of [-5.5, -6]) {
      const f = live([A(x, 0), D()])
      put(f, 1, x, R, 0)
      f.action(A(x, 0), 'grab', 0)
      f.action(A(x, 0), 'shoot', PX)
      expect(priv(f).meta[1]!.flying!.outside, `x = ${x}`).toBe(false)
    }
    const g = live([A(-6.01, 0), D()])
    put(g, 1, -6.01, R, 0)
    g.action(A(-6.01, 0), 'grab', 0)
    g.action(A(-6.01, 0), 'shoot', PX)
    expect(priv(g).meta[1]!.flying!.outside).toBe(true)
  })
})

describe('打中人', () => {
  const P = () => [A(), D(0, 0)]
  const hitAt = (setup: (f: Dodgeball) => void, players = P()) => {
    const f = live(players)
    setup(f)
    return { f, out: f.step(players) }
  }
  it('球速反向乘 0.3 再往上加 1（以同一步 stepBall 之後的速度為準），不再是飛行中，hits 加 1', () => {
    const f = live(P())
    f.action(A(), 'grab', 0)
    f.action(A(), 'shoot', PX)
    const ref = { ...f.balls[1]! }
    for (let i = 0; i < 100; i++) {
      stepBall(ref, BALL_DT, DODGEBALL_BALL, DODGEBALL_COURT)
      const sc = scores(f.step(P()))
      if (!sc.length) continue
      expect(sc).toEqual([{ t: 'score', side: 0, by: 'a', target: 'd', reason: 'hit' }])
      expect(f.balls[1]!.vx).toBeCloseTo(-ref.vx * HIT_BOUNCE, 9)
      expect(f.balls[1]!.vy).toBeCloseTo(-ref.vy * HIT_BOUNCE + HIT_UP, 9)
      expect(f.balls[1]!.vz).toBeCloseTo(-ref.vz * HIT_BOUNCE, 9)
      expect(priv(f).meta[1]!.flying).toBeNull()
      expect(f.round().hits).toBe(1)
      return
    }
    throw new Error('沒有命中')
  })
  it('水平距離 0.39（< 0.3 + 0.1）命中、0.41 穿過；斜著量也是水平距離', () => {
    expect(BODY_R + R).toBeCloseTo(0.4, 12)
    expect(scores(hitAt((f) => fly(f, 0, 0.39, 0.8, 0)).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 0.41, 0.8, 0)).out).length).toBe(0)
    expect(scores(hitAt((f) => fly(f, 0, 0, 0.8, -0.39)).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 0.28, 0.8, 0.28)).out).length).toBe(1) // 0.396
    expect(scores(hitAt((f) => fly(f, 0, 0.29, 0.8, 0.29)).out).length).toBe(0) // 0.410
  })
  it('高度：站著時球高 1.39 命中、1.41 穿過（上限 1.3 + 0.1）', () => {
    expect(BODY_H).toBe(1.3)
    expect(scores(hitAt((f) => fly(f, 0, 0, 1.39, 0)).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 0, 1.41, 0)).out).length).toBe(0)
  })
  it('高度：起跳中底部抬高 0.4，球高 0.31 命中、0.29 穿過；1.79 命中、1.81 穿過', () => {
    expect(JUMP_LIFT).toBe(0.4)
    const J = [A(), D(0, 0, { jumped: true })]
    expect(scores(hitAt((f) => fly(f, 0, 0, 0.31, 0), J).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 0, 0.29, 0), J).out).length).toBe(0)
    expect(scores(hitAt((f) => fly(f, 0, 0, 1.79, 0), J).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 0, 1.81, 0), J).out).length).toBe(0)
  })
  it('防守方剛好站在線上（|x| = 6）還是內場，會被打中；站出去 0.01 不會', () => {
    expect(scores(hitAt((f) => fly(f, 0, 6, 0.8, 0), [A(), D(6, 0)]).out).length).toBe(1)
    expect(scores(hitAt((f) => fly(f, 0, 6.01, 0.8, 0), [A(), D(6.01, 0)]).out).length).toBe(0)
  })
  it('內場出手、丟球的人不是進攻方隊伍：不算；隊友或觀戰者疊在防守方身上，球只打防守方', () => {
    expect(scores(hitAt((f) => fly(f, 0, 0, 0.8, 0, { by: 'a', team: 1, outside: false })).out).length).toBe(0)
    expect(scores(hitAt((f) => fly(f, 0, 0, 0.8, 0, { by: 'd', team: 2, outside: true })).out).length).toBe(0)
    const out = hitAt((f) => fly(f, 0, 0, 0.8, 0), [A(), pv('e', 2, 0, 0, 1), O(0, 0), D(0, 0)]).out
    expect(scores(out)).toEqual([{ t: 'score', side: 0, by: 'a', target: 'd', reason: 'hit' }])
  })
  it('同一顆球一次飛行只打中一個人（重疊的兩位防守方，清單前面的被打）', () => {
    const out = hitAt((f) => fly(f, 0, 0, 0.8, 0), [A(), D(0, 0), pv('e', 2, 0.1, 0, 2)]).out
    expect(scores(out)).toEqual([{ t: 'score', side: 0, by: 'a', target: 'd', reason: 'hit' }])
  })
  it('第一次觸地後不再是飛行中：球落地再碰到防守方不算', () => {
    const f = live(P())
    fly(f, 0, -3, 0.12, 0)
    f.balls[0]!.vy = -5
    f.step(P())
    expect(priv(f).meta[0]!.flying).toBeNull()
    put(f, 0, 0, 0.8, 0)
    expect(scores(f.step(P()))).toEqual([])
  })
  it('撞牆（球心貼到牆邊）後不再是飛行中；沒撞牆的對照組會命中', () => {
    for (const [x, still] of [[-17.95, false], [-17.85, true]] as const) {
      const f = live(P())
      fly(f, 0, x, 1, 0)
      f.step(P())
      expect(priv(f).meta[0]!.flying !== null, `x = ${x}`).toBe(still)
      put(f, 0, 0, 0.8, 0)
      expect(scores(f.step(P())).length).toBe(still ? 1 : 0)
    }
  })
  it('倒數中與等待中飛行中的球不打人', () => {
    const f = new Dodgeball()
    run(f, P(), 10)
    fly(f, 0, 0, 0.8, 0)
    expect(scores(f.step(P()))).toEqual([])
    expect(priv(f).phase).toBe('countdown')
    const g = live(P())
    run(g, [D()], 1) // 進攻方沒人 → waiting
    expect(priv(g).phase).toBe('waiting')
    fly(g, 0, 0, 0.8, 0)
    expect(scores(g.step([D()]))).toEqual([])
  })
  it('被打中的人有 120 步保護：命中後第 1 到 119 次 step 不再算，第 120 次 step 又可以', () => {
    const f = live(P())
    fly(f, 0, 0, 0.8, 0)
    expect(scores(f.step(P())).length).toBe(1)
    expect(priv(f).protect.get('d')).toBe(PROTECT_STEPS)
    for (let i = 1; i < PROTECT_STEPS; i++) {
      fly(f, 0, 0, 0.8, 0)
      expect(scores(f.step(P())).length, `第 ${i} 次`).toBe(0)
    }
    fly(f, 0, 0, 0.8, 0)
    expect(scores(f.step(P())).length).toBe(1)
    expect(f.round().hits).toBe(2)
  })
  it('保護記錄會自己消失（含已經離場的人）', () => {
    const f = live(P())
    fly(f, 0, 0, 0.8, 0)
    f.step(P())
    expect(priv(f).protect.size).toBe(1)
    run(f, [A()], PROTECT_STEPS)
    expect(priv(f).protect.size).toBe(0)
  })
})

describe('出界', () => {
  const OUT = () => D(0, 6.5)
  it('倒數中不算；計時開始後連續站滿 120 步（第 299 次 step）算一次，沒有 by', () => {
    const f = new Dodgeball()
    const P = [A(), OUT()]
    expect(scores(run(f, P, 298))).toEqual([])
    expect(scores(run(f, P, 1))).toEqual([{ t: 'score', side: 0, target: 'd', reason: 'out_of_court' }])
    expect(OUT_STEPS).toBe(120)
  })
  it('命中後有保護，下一次是保護結束後再站滿 120 步（相隔 239 步）', () => {
    const f = live([A(), OUT()])
    const hits: number[] = []
    for (let i = 0; i < 800; i++) if (scores(f.step([A(), OUT()])).length) hits.push(i)
    expect(hits).toEqual([118, 357, 596]) // live 那一步（索引 179）已經算第 1 步
  })
  it('回到內場（含線上）計步歸零；命中後計步清掉、保護中不計', () => {
    const f = live([A(), OUT()])
    expect(priv(f).outside.get('d')).toBe(1)
    run(f, [A(), OUT()], 99)
    expect(priv(f).outside.get('d')).toBe(100)
    run(f, [A(), D(6, 4)], 1)
    expect(priv(f).outside.has('d')).toBe(false)
    expect(scores(run(f, [A(), OUT()], 119))).toEqual([])
    expect(scores(run(f, [A(), OUT()], 1)).length).toBe(1)
    expect(priv(f).outside.has('d')).toBe(false)
    expect(priv(f).protect.get('d')).toBe(PROTECT_STEPS)
    run(f, [A(), OUT()], 50)
    expect(priv(f).outside.has('d')).toBe(false)
  })
  it('離場的人出界計步歸零：回來後要重新連續站滿 120 步（第 119 步還沒、第 120 步算）', () => {
    const f = live([A(), OUT()])
    run(f, [A(), OUT()], 71)
    expect(priv(f).outside.get('d')).toBe(72)
    run(f, [A(), B()], 1) // d 離場（可能去了別的場景）
    expect(priv(f).outside.has('d')).toBe(false)
    run(f, [A(), B()], 300) // 離場多久都一樣
    expect(scores(run(f, [A(), OUT()], 119))).toEqual([])
    expect(scores(run(f, [A(), OUT()], 1))).toEqual([{ t: 'score', side: 0, target: 'd', reason: 'out_of_court' }])
  })
  it('進攻方、觀戰者站在外場不算出界', () => {
    const P = [A(), D(), O(0, 6)]
    expect(scores(run(live(P), P, 500))).toEqual([])
  })
  it('等待中計步不增加也不歸零（暫停）；回到 live 接著數', () => {
    const f = live([A(), OUT()])
    run(f, [A(), OUT()], 50)
    expect(priv(f).outside.get('d')).toBe(51)
    run(f, [OUT()], 10) // 進攻方離場 → waiting
    expect(priv(f).phase).toBe('waiting')
    expect(priv(f).outside.get('d')).toBe(51)
    run(f, [A(), OUT()], 1) // 回 live，同一步就數
    expect(priv(f).outside.get('d')).toBe(52)
  })
})

describe('一輪的結束與換邊', () => {
  it('最後一次命中：score → hold 0（還拿著球的人）→ round（第 2 輪倒數）；球回起始位置、保護與出界計步清空', () => {
    const P = [A(), B(), D()]
    const f = live(P)
    expect(f.action(B(), 'grab', 0)).toBeNull()
    f.step(P)
    priv(f).hits = priv(f).goal - 1
    fly(f, 1, 0, 0.8, 0)
    priv(f).outside.set('x', 5)
    const out = f.step(P)
    expect(out).toEqual([
      { t: 'score', side: 0, by: 'a', target: 'd', reason: 'hit' },
      { t: 'hold', id: 'b', item: 0 },
      { t: 'round', no: 2, attack: 1, phase: 'countdown', countdownMs: 3000, hits: 0, goal: 0, elapsedMs: 0, times: [33, null], goals: [10, null] },
    ])
    expect(f.balls.map((b) => [b.x, b.y, b.z, b.vx, b.holder])).toEqual([
      [DODGEBALL.ballX, R, 0, 0, 0xff],
      [-DODGEBALL.ballX, R, 0, 0, 0xff],
    ])
    expect(priv(f).protect.size).toBe(0)
    expect(priv(f).outside.size).toBe(0)
    expect(priv(f).meta.every((m) => m.holder === null && m.flying === null && m.idle === 0)).toBe(true)
  })
  it('結束那一步剩下的球不再處理：第二顆球打中另一位防守方不算', () => {
    const P = [A(), D(0, 0), pv('e', 2, 1, 1, 2), pv('g', 3, 0, 7, 2)]
    const f = live(P)
    expect(f.round().goal).toBe(30)
    priv(f).hits = 29
    fly(f, 0, 0, 0.8, 0) // 打 d：到達目標
    fly(f, 1, 1, 0.8, 1) // 打 e：同一步，但這一輪已經結束
    const out = f.step(P)
    expect(scores(out).map((s) => s.target)).toEqual(['d'])
    expect(f.round()).toMatchObject({ no: 2, hits: 0 })
    expect(f.balls[1]).toMatchObject({ x: -DODGEBALL.ballX, y: R, vx: 0 })
  })
  it('結束那一步後面的出界判定不再處理：另一位防守方的計步沒有重新開始', () => {
    const P = [A(), pv('d', 1, 0, 6.5, 2), pv('e', 2, 0, -6.5, 2)]
    const f = live(P)
    priv(f).hits = 19
    priv(f).outside.set('d', OUT_STEPS - 1)
    priv(f).outside.set('e', OUT_STEPS - 1)
    const out = f.step(P)
    expect(scores(out)).toEqual([{ t: 'score', side: 0, target: 'd', reason: 'out_of_court' }])
    expect(f.round()).toMatchObject({ no: 2, attack: 1 })
    expect(priv(f).outside.size).toBe(0)
  })
  it('第 2 輪的最後一次命中：score → round（兩輪結果齊全）→ end；之後 step 沒有回報、動作都 out_of_reach', () => {
    const P1 = [A(0, 0), D(0, 0)]
    const f = live(P1)
    priv(f).hits = priv(f).goal - 1
    fly(f, 0, 0, 0.8, 0)
    f.step(P1)
    run(f, P1, COUNTDOWN_STEPS)
    expect(f.round()).toMatchObject({ no: 2, attack: 1, phase: 'live', goal: 10 })
    priv(f).hits = 9
    fly(f, 0, 0, 0.8, 0, { by: 'd', team: 2, outside: true })
    const out = f.step(P1)
    expect(out.map((o) => o.t)).toEqual(['score', 'round', 'end'])
    expect(out[0]).toEqual({ t: 'score', side: 1, by: 'd', target: 'a', reason: 'hit' })
    const r = out[1] as Extract<Outcome, { t: 'round' }>
    expect(r).toMatchObject({ no: 2, attack: 1, hits: 10, goal: 10, phase: 'live', goals: [10, 10] })
    expect(r.times[0]).not.toBeNull()
    expect(r.times[1]).not.toBeNull()
    expect(out[2]).toEqual({ t: 'end', winner: winnerOf({ ms: r.times[0]!, goal: 10, hits: 10 }, { ms: r.times[1]!, goal: 10, hits: 10 }) })
    expect(run(f, P1, 100)).toEqual([])
    expect(f.action(P1[0]!, 'grab', 0)).toBe('out_of_reach')
    expect(f.action(P1[1]!, 'shoot', 0)).toBe('out_of_reach')
    expect(f.action(P1[1]!, 'kick', 0)).toBe('wrong_sport')
    expect(f.action(O(), 'grab', 0)).toBe('no_team')
  })
  it('每輪上限：計時滿 36000 步那一步直接結束（hits 不到目標也記錄）；35999 步還沒', () => {
    const P = [A(), D()]
    const f = live(P)
    expect(rounds(run(f, P, ROUND_MAX_STEPS - 1))).toEqual([])
    expect(f.round().elapsedMs).toBe(599983)
    expect(run(f, P, 1)).toEqual([
      { t: 'round', no: 2, attack: 1, phase: 'countdown', countdownMs: 3000, hits: 0, goal: 0, elapsedMs: 0, times: [600000, null], goals: [10, null] },
    ])
  })
  it('第 2 輪也有上限：結束比賽並依命中率分勝負（0 對 0 平手，3/10 對 1/10 龍隊贏）', () => {
    const P = [A(0, 0), D()] // 兩輪的防守方都站在內場，不會出界
    const f = live(P)
    run(f, P, ROUND_MAX_STEPS + COUNTDOWN_STEPS)
    expect(priv(f).phase).toBe('live')
    const out = run(f, P, ROUND_MAX_STEPS)
    expect(out.map((o) => o.t)).toEqual(['round', 'end'])
    expect(out[0]).toMatchObject({ times: [600000, 600000], goals: [10, 10], hits: 0 })
    expect(out[1]).toEqual({ t: 'end', winner: 2 })
    const g = live(P)
    priv(g).hits = 3
    run(g, P, ROUND_MAX_STEPS + COUNTDOWN_STEPS)
    priv(g).hits = 1
    const last = run(g, P, ROUND_MAX_STEPS)
    expect(last[last.length - 1]).toEqual({ t: 'end', winner: 0 })
  })
})

describe('等待與重新倒數', () => {
  it('倒數結束時沒有防守方 → waiting（目標 0）；到齊後從頭倒數 180 步（轉換那一步不算）再 live', () => {
    const f = new Dodgeball()
    expect(run(f, [A()], COUNTDOWN_STEPS)).toEqual([expect.objectContaining({ t: 'round', phase: 'waiting', goal: 0, countdownMs: 0 })])
    expect(run(f, [A()], 50)).toEqual([])
    expect(run(f, [A(), D()], 1)).toEqual([expect.objectContaining({ phase: 'countdown', countdownMs: 3000 })])
    expect(run(f, [A(), D()], COUNTDOWN_STEPS - 1)).toEqual([])
    expect(run(f, [A(), D()], 1)).toEqual([expect.objectContaining({ phase: 'live', goal: 10 })])
  })
  it('倒數進行中某隊還沒到：倒數照跑（只在倒數結束那一步看人）', () => {
    const f = new Dodgeball()
    run(f, [A()], 100)
    expect(run(f, [A(), D()], COUNTDOWN_STEPS - 100)).toEqual([expect.objectContaining({ phase: 'live', goal: 10 })])
  })
  it('計時中某隊離開：waiting，elapsed 停住；回來直接 live、不倒數、目標不變', () => {
    const f = live([A(), D()])
    run(f, [A(), D()], 60)
    const e = f.round().elapsedMs
    expect(e).toBe(1000)
    expect(run(f, [D()], 1)).toEqual([expect.objectContaining({ phase: 'waiting', goal: 10, elapsedMs: e })])
    run(f, [D()], 100)
    expect(f.round().elapsedMs).toBe(e)
    expect(run(f, [A(), D()], 1)).toEqual([expect.objectContaining({ phase: 'live', goal: 10, elapsedMs: e, countdownMs: 0 })])
    run(f, [A(), D()], 1)
    expect(f.round().elapsedMs).toBeGreaterThan(e)
  })
  it('等待中保護時間照樣減少', () => {
    const f = live([A(), D()])
    fly(f, 0, 0, 0.8, 0)
    f.step([A(), D()])
    run(f, [D()], 30)
    expect(priv(f).protect.get('d')).toBe(PROTECT_STEPS - 30)
  })
})

describe('閒置的球', () => {
  it('球連續 1200 次 step 沒人撿也沒人丟就回起始位置、靜止；1199 次還在', () => {
    const P = [A(), D()]
    const f = live(P)
    put(f, 0, 3, R, 3)
    priv(f).meta[0]!.idle = 0
    run(f, P, STUCK_STEPS - 1)
    expect(f.balls[0]).toMatchObject({ x: 3, z: 3 })
    run(f, P, 1)
    expect(f.balls[0]).toMatchObject({ x: DODGEBALL.ballX, y: R, z: 0, vx: 0, vy: 0, vz: 0, holder: 0xff })
    expect(priv(f).meta[0]!.idle).toBe(0)
  })
  it('持球期間不計；丟出去重新計時；回到起始位置也清掉飛行中', () => {
    const P = [A(), D()]
    const f = live(P)
    f.action(A(), 'grab', 0)
    run(f, P, 500)
    expect(priv(f).meta[1]!.idle).toBe(0)
    f.action(A(), 'shoot', PX)
    run(f, P, STUCK_STEPS - 1)
    expect(f.balls[1]!.x).not.toBe(-DODGEBALL.ballX)
    run(f, P, 1)
    expect(f.balls[1]).toMatchObject({ x: -DODGEBALL.ballX, z: 0, vx: 0 })
    expect(priv(f).meta[1]!.flying).toBeNull()
  })
})

describe('共用固定資料 dodgeball-script.json', () => {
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
  type RoundFields = { no: number; attack: number; phase: string; countdownMs: number; hits: number; goal: number; elapsedMs: number; times: Array<number | null>; goals: Array<number | null> }
  type Result = { step: number } & (
    | { t: 'score'; side: number; by: string | null; target: string | null; reason: string }
    | { t: 'hold'; id: string; item: number }
    | ({ t: 'round' } & RoundFields)
    | { t: 'end'; winner: number }
  )
  interface BallState {
    x: number
    y: number
    z: number
    vx: number
    vy: number
    vz: number
    frozen: boolean
    holder: number
  }
  interface Expected {
    balls: BallState[]
    acks: Array<string | null>
    outcomes: Result[]
    samples: Array<{ step: number; balls: Array<{ x: number; y: number; z: number; holder: number }> }>
  }
  interface Case {
    name: string
    steps: number
    /** 每幾步取一次球的樣本；省略為 30。 */
    sampleEvery?: number
    players: Pl[]
    script: Array<{ at: number; set?: Pl[]; remove?: number[]; action?: { n: number; action: string; dir: number } }>
    expected?: Expected
  }
  const FIXTURE = new URL('../../../../../server/tests/dodgeball-script.json', import.meta.url)
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; cases: Case[] }

  /** 重播規則寫在檔案的 _comment，Rust 照同一套做。 */
  const play = (c: Case): Expected => {
    let players = c.players.map((p) => ({ ...p }))
    const f = new Dodgeball()
    const acks: Array<string | null> = []
    const outcomes: Result[] = []
    const samples: Expected['samples'] = []
    const every = c.sampleEvery ?? 30
    for (let step = 0; step < c.steps; step++) {
      for (const s of c.script) {
        if (s.at !== step) continue
        if (s.remove) players = players.filter((p) => !s.remove!.includes(p.n))
        for (const p of s.set ?? []) {
          const i = players.findIndex((o) => o.n === p.n)
          if (i < 0) players.push({ ...p })
          else players[i] = { ...p }
        }
        if (s.action) acks.push(f.action(players.find((o) => o.n === s.action!.n)!, s.action.action, s.action.dir))
      }
      for (const p of players) {
        p.x += p.vx / 60
        p.z += p.vz / 60
      }
      for (const o of f.step(players as PlayerView[])) {
        if (o.t === 'hold') outcomes.push({ step, t: 'hold', id: o.id, item: o.item })
        else if (o.t === 'score') outcomes.push({ step, t: 'score', side: o.side, by: o.by ?? null, target: o.target ?? null, reason: o.reason })
        else if (o.t === 'round') {
          const { t, ...rest } = o
          outcomes.push({ step, t, ...rest })
        } else outcomes.push({ step, t: 'end', winner: o.winner })
      }
      if (step % every === every - 1) samples.push({ step, balls: f.balls.map((b) => ({ x: b.x, y: b.y, z: b.z, holder: b.holder })) })
    }
    return { balls: f.balls.map((b) => ({ x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, frozen: b.frozen, holder: b.holder })), acks, outcomes, samples }
  }

  if (process.env.UPDATE_FIXTURES === '1') {
    it('寫回預期結果', () => {
      for (const c of file.cases) c.expected = play(c)
      writeFileSync(FIXTURE, JSON.stringify(file, null, 1) + '\n')
    })
    return
  }

  const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), what).toBeLessThan(1e-6)
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = play(c)
    const want = c.expected!
    expect(r.acks).toEqual(want.acks)
    expect(r.outcomes).toEqual(want.outcomes)
    expect(r.balls.length).toBe(want.balls.length)
    r.balls.forEach((b, i) => {
      expect(b.frozen).toBe(want.balls[i]!.frozen)
      expect(b.holder).toBe(want.balls[i]!.holder)
      for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) near(b[k], want.balls[i]![k], `ball ${i} ${k}`)
    })
    expect(r.samples.length).toBe(want.samples.length)
    r.samples.forEach((s, i) => {
      const w = want.samples[i]!
      s.balls.forEach((b, j) => {
        expect(b.holder, `step ${w.step} ball ${j}`).toBe(w.balls[j]!.holder)
        for (const k of ['x', 'y', 'z'] as const) near(b[k], w.balls[j]![k], `step ${w.step} ball ${j} ${k}`)
      })
    })
  })
})
