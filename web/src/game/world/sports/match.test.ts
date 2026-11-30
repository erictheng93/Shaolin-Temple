import { describe, expect, it, vi } from 'vitest'
import { decodeBalls } from '../../net/binaryFrame'
import { BALL_DT } from '../ball'
import { EMPTY_STOP_MS, Match, SPORTS, SPORT_ACTIONS, type HoldMsg, type MatchMsg, type ScoreMsg } from './match'
import type { PlayerView } from './types'

const STEP_MS = BALL_DT * 1000
const T0 = 1_794_787_200_000
const LEFT = -Math.PI / 2
const dragon: PlayerView = { id: 'd', n: 0, x: 0.8, z: 0, vx: 0, vz: 0, team: 1 }
const started = (): Match => {
  const m = new Match()
  m.start(1, T0)
  return m
}
/** 時鐘推進器：每次呼叫剛好前進一步（多給 0.05 毫秒避免大數浮點誤差少算一步）。 */
const stepper = (m: Match, players: PlayerView[] = [], online = 1) => {
  let k = 0
  return (): { msgs: Array<MatchMsg | ScoreMsg | HoldMsg>; sendBalls: boolean } => m.tick(T0 + ++k * STEP_MS + 0.05, players, online)
}
const ballFrame = (m: Match) => decodeBalls(m.frame(T0)!)!.balls[0]!

describe('Match 開始與結束', () => {
  it('沒有規則的佈置（0）與超出範圍的編號不能開始', () => {
    for (const layout of [0, 5, -1]) {
      const m = new Match()
      expect(m.start(layout, T0), `layout ${layout}`).toBeNull()
      expect(m.on).toBe(false)
      expect(m.frame(T0)).toBeNull()
    }
    expect(SPORTS[1]).not.toBeNull()
    expect(SPORTS[2]).not.toBeNull()
    expect(SPORTS[3]).not.toBeNull()
    expect(SPORTS[4]).not.toBeNull()
  })
  it('start 的訊息帶 endsAt（開始時間 + 5 分鐘）、比分 0:0', () => {
    expect(new Match().start(1, T0)).toEqual({ t: 'match', on: true, layout: 1, score: [0, 0], endsAt: T0 + 300_000 })
  })
  it('比賽中重複 start 回 null，不重置', () => {
    const m = started()
    expect(m.start(1, T0 + 1000)).toBeNull()
    expect(m.endsAt).toBe(T0 + 300_000)
  })
  it('stop() 的訊息沒有 endsAt；沒在比賽回 null；停止後可以再開始（比分歸零）', () => {
    const m = started()
    expect(m.stop()).toEqual({ t: 'match', on: false, layout: 1, score: [0, 0] })
    expect(m.stop()).toBeNull()
    expect(m.message()).not.toHaveProperty('endsAt')
    expect(m.start(1, T0 + 5)).toMatchObject({ on: true, endsAt: T0 + 5 + 300_000 })
  })
  it('運動動作清單', () => {
    expect([...SPORT_ACTIONS]).toEqual(['kick', 'hit', 'shoot', 'grab'])
  })
})

describe('Match.tick', () => {
  it('依時間補步，一次最多 6 步（超過的時間丟掉）', () => {
    const m = started()
    // 凍結要 60 步：每次 1 秒只補 6 步，前 9 次仍凍結、第 10 次解凍
    for (let i = 1; i <= 9; i++) m.tick(T0 + i * 1000, [], 1)
    expect(ballFrame(m).frozen).toBe(true)
    m.tick(T0 + 10_000, [], 1)
    expect(ballFrame(m).frozen).toBe(false)
  })
  it('不到一步的間隔不推進', () => {
    const m = started()
    for (let i = 1; i <= 100; i++) m.tick(T0 + i * 1, [], 1) // 共 100 ms，約 6 步
    expect(ballFrame(m).frozen).toBe(true)
  })
  it('沒在比賽時 tick 什麼都不做', () => {
    expect(new Match().tick(T0, [], 1)).toEqual({ msgs: [], sendBalls: false })
  })
  it('沒比賽時 action 回 no_match；比賽中交給規則', () => {
    const m = new Match()
    expect(m.action(dragon, 'kick', LEFT)).toBe('no_match')
    m.start(1, T0)
    expect(m.action(dragon, 'hit', LEFT)).toBe('wrong_sport')
    expect(m.action(dragon, 'kick', LEFT)).toBe('out_of_reach') // 還凍結著
    m.stop()
    expect(m.action(dragon, 'kick', LEFT)).toBe('no_match')
  })
  it('球靜止或凍結時每 30 步送一次；球在動時每 2 步一次', () => {
    const m = started()
    const next = stepper(m, [dragon])
    let sent = 0
    for (let i = 0; i < 60; i++) if (next().sendBalls) sent++
    expect(sent).toBe(3) // 凍結中：開賽第一步立刻送一則，之後每 30 步一則
    expect(m.action(dragon, 'kick', LEFT)).toBeNull()
    sent = 0
    for (let i = 0; i < 20; i++) if (next().sendBalls) sent++
    expect(sent).toBe(10) // 球在飛
  })
  it('frame() 可被 decodeBalls 解回來（球的位置、凍結旗標、持有者）', () => {
    const m = started()
    expect(ballFrame(m)).toEqual({ id: 0, frozen: true, holder: 255, x: 0, y: 0.11, z: 0, vx: 0, vy: 0, vz: 0 })
    const next = stepper(m, [dragon])
    for (let i = 0; i < 60; i++) next()
    m.action(dragon, 'kick', LEFT)
    next()
    const b = ballFrame(m)
    expect(b.frozen).toBe(false)
    expect(b.vx).toBeLessThan(-11)
    expect(b.vy).toBeGreaterThan(2)
    expect(b.x).toBeLessThan(0)
  })
})

/** 龍隊站在球旁一直踢向 −x 球門，直到比賽結束（或超過 sim 時間）。回傳所有訊息。 */
const playUntilEnd = (m: Match, limitSteps = 60 * 200): Array<MatchMsg | ScoreMsg | HoldMsg> => {
  const next = stepper(m, [dragon])
  const all: Array<MatchMsg | ScoreMsg | HoldMsg> = []
  for (let i = 0; i < limitSteps && m.on; i++) {
    m.action(dragon, 'kick', LEFT)
    all.push(...next().msgs)
  }
  return all
}

describe('Match 得分與勝負', () => {
  it('進球訊息帶累加的比分、進球者與原因', () => {
    const m = started()
    const msgs = playUntilEnd(m)
    const scores = msgs.filter((x): x is ScoreMsg => x.t === 'score')
    expect(scores.length).toBe(5)
    scores.forEach((s, i) => expect(s).toEqual({ t: 'score', score: [i + 1, 0], side: 0, by: 'd', reason: 'goal' }))
  })
  it('先到 5 分結束並帶 winner，結束訊息沒有 endsAt、之後不再有幀', () => {
    const m = started()
    const msgs = playUntilEnd(m)
    expect(msgs[msgs.length - 1]).toEqual({ t: 'match', on: false, layout: 1, score: [5, 0], winner: 0 })
    expect(m.on).toBe(false)
    expect(m.frame(T0)).toBeNull()
  })
  it('時間到（5 分鐘）：比分高的贏', () => {
    const m = started()
    const next = stepper(m, [dragon])
    for (let i = 0; i < 60; i++) next()
    m.action(dragon, 'kick', LEFT)
    for (let i = 0; i < 100; i++) next()
    expect(m.score).toEqual([1, 0])
    const r = m.tick(T0 + 300_000, [dragon], 1)
    expect(r.msgs).toEqual([{ t: 'match', on: false, layout: 1, score: [1, 0], winner: 0 }])
    expect(m.on).toBe(false)
  })
  it('時間到：虎隊領先 winner 1、相同 winner 2', () => {
    const tied = started()
    expect(tied.tick(T0 + 300_000, [], 1).msgs).toEqual([{ t: 'match', on: false, layout: 1, score: [0, 0], winner: 2 }])
    const m = started()
    m.score = [0, 2]
    expect(m.tick(T0 + 300_000, [], 1).msgs).toEqual([{ t: 'match', on: false, layout: 1, score: [0, 2], winner: 1 }])
  })
  it('時間還沒到不結束', () => {
    const m = started()
    expect(m.tick(T0 + 299_999, [], 1).msgs).toEqual([])
    expect(m.on).toBe(true)
  })
})

describe('Match 演武場沒人', () => {
  it('120 秒沒人就結束（沒有 winner、沒有 endsAt）；之前不結束', () => {
    const m = started()
    expect(m.tick(T0 + EMPTY_STOP_MS - 1, [], 0).msgs).toEqual([])
    expect(m.on).toBe(true)
    const r = m.tick(T0 + EMPTY_STOP_MS, [], 0)
    expect(r).toEqual({ msgs: [{ t: 'match', on: false, layout: 1, score: [0, 0] }], sendBalls: false })
    expect(m.on).toBe(false)
  })
  it('有人就不結束，而且重新計時', () => {
    const m = started()
    m.tick(T0 + 100_000, [], 2)
    expect(m.tick(T0 + 200_000, [], 0).msgs).toEqual([]) // 離上次有人 100 秒
    expect(m.on).toBe(true)
    expect(m.tick(T0 + 220_000, [], 0).msgs).toHaveLength(1)
  })
})

describe('Match 羽球（佈置 2）', () => {
  const RACK = { x: 3.5, z: 4.6 }
  const racketMan: PlayerView = { id: 'd', n: 0, x: RACK.x, z: RACK.z, vx: 0, vz: 0, team: 1 }
  it('佈置 2 可以開始，endsAt 是 10 分鐘後、比分 0:0', () => {
    expect(new Match().start(2, T0)).toEqual({ t: 'match', on: true, layout: 2, score: [0, 0], endsAt: T0 + 600_000 })
  })
  it('規則回報的 hold 原樣出現在 msgs，不影響比分', () => {
    const m = new Match()
    m.start(2, T0)
    expect(m.action(racketMan, 'grab', 0)).toBeNull()
    const r = m.tick(T0 + STEP_MS + 0.05, [racketMan], 1)
    expect(r.msgs).toEqual([{ t: 'hold', id: 'd', item: 1 }])
    expect(m.score).toEqual([0, 0])
    expect(m.on).toBe(true)
  })
  it('時間到的時刻是 10 分鐘（不是 5 分鐘）', () => {
    const m = new Match()
    m.start(2, T0)
    expect(m.tick(T0 + 300_000, [], 1).msgs).toEqual([])
    expect(m.tick(T0 + 599_999, [], 1).msgs).toEqual([])
    expect(m.tick(T0 + 600_000, [], 1).msgs).toEqual([{ t: 'match', on: false, layout: 2, score: [0, 0], winner: 2 }])
  })
  it('先到 21 分結束並帶 winner：20 分時還沒結束，第 21 分的 score 之後接 match 結束', () => {
    const m = new Match()
    m.start(2, T0)
    m.score = [20, 0]
    const server: PlayerView = { ...racketMan, x: 3.5, z: 0.4 }
    const next = stepper(m, [server])
    m.action({ ...server, x: RACK.x, z: RACK.z }, 'grab', 0)
    next()
    expect(m.action(server, 'hit', LEFT)).toBeNull() // 發球：高遠球落在虎隊場內，龍隊得分
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    for (let i = 0; i < 300 && m.on; i++) msgs.push(...next().msgs)
    expect(msgs).toEqual([
      { t: 'score', score: [21, 0], side: 0, by: 'd', reason: 'rally' },
      { t: 'match', on: false, layout: 2, score: [21, 0], winner: 0 },
    ])
    expect(m.on).toBe(false)
  })
  it('20 分時得分不結束', () => {
    const m = new Match()
    m.start(2, T0)
    m.score = [19, 0]
    const server: PlayerView = { ...racketMan, x: 3.5, z: 0.4 }
    const next = stepper(m, [server])
    m.action({ ...server, x: RACK.x, z: RACK.z }, 'grab', 0)
    next()
    m.action(server, 'hit', LEFT)
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    for (let i = 0; i < 150; i++) msgs.push(...next().msgs)
    expect(msgs.map((x) => x.t)).toEqual(['score'])
    expect(m.on).toBe(true)
    expect(m.score).toEqual([20, 0])
  })
})

describe('Match 排球（佈置 4）', () => {
  const serverMan: PlayerView = { id: 'd', n: 0, x: 8, z: 0, vx: 0, vz: 0, team: 1 }
  it('佈置 4 可以開始，endsAt 是 10 分鐘後、比分 0:0', () => {
    expect(new Match().start(4, T0)).toEqual({ t: 'match', on: true, layout: 4, score: [0, 0], endsAt: T0 + 600_000 })
    expect(SPORTS[4]).toMatchObject({ key: 'volleyball', target: 25, durationMs: 600_000 })
  })
  it('時間到的時刻是 10 分鐘', () => {
    const m = new Match()
    m.start(4, T0)
    expect(m.tick(T0 + 599_999, [], 1).msgs).toEqual([])
    expect(m.tick(T0 + 600_000, [], 1).msgs).toEqual([{ t: 'match', on: false, layout: 4, score: [0, 0], winner: 2 }])
  })
  it('先到 25 分結束並帶 winner：24 分時發球得分，score 之後接 match 結束', () => {
    const m = new Match()
    m.start(4, T0)
    m.score = [24, 0]
    const next = stepper(m, [serverMan])
    next()
    expect(m.action(serverMan, 'hit', LEFT)).toBeNull() // 發球落在虎隊場內，龍隊得分
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    for (let i = 0; i < 400 && m.on; i++) msgs.push(...next().msgs)
    expect(msgs).toEqual([
      { t: 'score', score: [25, 0], side: 0, by: 'd', reason: 'rally' },
      { t: 'match', on: false, layout: 4, score: [25, 0], winner: 0 },
    ])
  })
  it('24 分以前得分不結束', () => {
    const m = new Match()
    m.start(4, T0)
    m.score = [23, 0]
    const next = stepper(m, [serverMan])
    next()
    m.action(serverMan, 'hit', LEFT)
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    for (let i = 0; i < 150; i++) msgs.push(...next().msgs)
    expect(msgs.map((x) => x.t)).toEqual(['score'])
    expect(m.on).toBe(true)
    expect(m.score).toEqual([24, 0])
  })
})

describe('Match 籃球（佈置 3）', () => {
  const man: PlayerView = { id: 'd', n: 0, x: 0.5, z: 0, vx: 0, vz: 0, team: 1 }
  it('佈置 3 可以開始，endsAt 是 10 分鐘後、比分 0:0；目標 30 分', () => {
    expect(new Match().start(3, T0)).toEqual({ t: 'match', on: true, layout: 3, score: [0, 0], endsAt: T0 + 600_000 })
    expect(SPORTS[3]).toMatchObject({ key: 'basketball', target: 30, durationMs: 600_000 })
  })
  it('時間到的時刻是 10 分鐘', () => {
    const m = new Match()
    m.start(3, T0)
    expect(m.tick(T0 + 599_999, [], 1).msgs).toEqual([])
    expect(m.tick(T0 + 600_000, [], 1).msgs).toEqual([{ t: 'match', on: false, layout: 3, score: [0, 0], winner: 2 }])
  })
  it('開賽的第一則球幀立刻送（球不凍結）：球在中圈、沒人持有', () => {
    const m = new Match()
    m.start(3, T0)
    expect(ballFrame(m)).toMatchObject({ frozen: false, holder: 255, x: 0, z: 0 })
    expect(m.tick(T0 + STEP_MS + 0.05, [man], 1).sendBalls).toBe(true)
  })
  it('持球時球幀是「安靜」的：每 30 步送一次（持球者在走動、球在動也一樣）；球出手後在飛才每 2 步一次', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const m = new Match()
    m.start(3, T0)
    const walker = { ...man, vx: 2 }
    const next = stepper(m, [walker])
    expect(m.action(walker, 'grab', 0)).toBeNull()
    next()
    let sent = 0
    for (let i = 0; i < 60; i++) if (next().sendBalls) sent++
    expect(sent).toBe(2)
    expect(ballFrame(m).holder).toBe(0)
    expect(m.action(walker, 'shoot', LEFT)).toBeNull() // 面向龍隊要攻的 −x 籃框：投籃
    sent = 0
    for (let i = 0; i < 20; i++) if (next().sendBalls) sent++
    expect(sent).toBe(10)
    vi.restoreAllMocks()
  })
  /** 龍隊從 x 零誤差投籃，直到得分（或比賽結束）：回傳所有非 hold 訊息。 */
  const shootFrom = (start: [number, number], x: number) => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5) // 沒有投籃誤差
    const m = new Match()
    m.start(3, T0)
    m.score = start
    const shooter: PlayerView = { ...man, x: 0.5 }
    const next = stepper(m, [shooter])
    expect(m.action(shooter, 'grab', 0)).toBeNull()
    next()
    shooter.x = x
    next()
    expect(m.action(shooter, 'shoot', LEFT)).toBeNull()
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    for (let i = 0; i < 300 && m.on; i++) msgs.push(...next().msgs)
    vi.restoreAllMocks()
    return { m, msgs: msgs.filter((x) => x.t !== 'hold') }
  }
  it('兩分球加 2 分：28 分投進兩分剛好 30 分結束，score 之後接 match 結束並帶 winner', () => {
    const { m, msgs } = shootFrom([28, 0], -8)
    expect(msgs).toEqual([
      { t: 'score', score: [30, 0], side: 0, by: 'd', reason: 'basket2' },
      { t: 'match', on: false, layout: 3, score: [30, 0], winner: 0 },
    ])
    expect(m.on).toBe(false)
  })
  it('三分球加 3 分：29 分投進三分變 32 分、結束（超過目標也算）', () => {
    const { msgs } = shootFrom([29, 0], -3)
    expect(msgs).toEqual([
      { t: 'score', score: [32, 0], side: 0, by: 'd', reason: 'basket3' },
      { t: 'match', on: false, layout: 3, score: [32, 0], winner: 0 },
    ])
  })
  it('29 分以前不結束：26 分 + 三分 = 29 分，比賽繼續；score 訊息不帶 points', () => {
    const { m, msgs } = shootFrom([26, 0], -3)
    expect(msgs).toEqual([{ t: 'score', score: [29, 0], side: 0, by: 'd', reason: 'basket3' }])
    expect(m.on).toBe(true)
  })
  it('比分上限 255：254 分 + 三分 = 255（不溢位）', () => {
    const { msgs } = shootFrom([254, 0], -3)
    expect(msgs[0]).toEqual({ t: 'score', score: [255, 0], side: 0, by: 'd', reason: 'basket3' })
  })
  it('運動動作：hit／kick 是 wrong_sport；沒比賽是 no_match', () => {
    const m = new Match()
    expect(m.action(man, 'grab', 0)).toBe('no_match')
    m.start(3, T0)
    expect(m.action(man, 'hit', LEFT)).toBe('wrong_sport')
    expect(m.action(man, 'kick', LEFT)).toBe('wrong_sport')
  })
})
