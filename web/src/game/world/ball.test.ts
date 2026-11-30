/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BALL_DT, ballAtRest, stepBall, type Ball, type BallParams, type Court, type StepEvents } from './ball'
import { BADMINTON_COURT, BASKETBALL_COURT, DODGEBALL_COURT, FOOTBALL_COURT, VOLLEYBALL_COURT } from './courts'
import { SHUTTLE } from './sports/badminton'
import { BASKETBALL_BALL } from './sports/basketball'
import { DODGEBALL_BALL } from './sports/dodgeball'
import { FOOTBALL_BALL } from './sports/football'
import { VOLLEYBALL_BALL } from './sports/volleyball'

const at = (x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): Ball => ({ x, y, z, vx, vy, vz })
const run = (b: Ball, steps: number, params: BallParams = FOOTBALL_BALL, court: Court = FOOTBALL_COURT) => {
  const events: Array<StepEvents & { step: number }> = []
  for (let i = 0; i < steps; i++) {
    const ev = stepBall(b, BALL_DT, params, court)
    if (ev.ground || ev.net || ev.crossX || ev.ringDown !== undefined || ev.rim || ev.board) events.push({ step: i, ...ev })
  }
  return events
}

describe('stepBall', () => {
  it('落下的球彈起，越彈越低，最後停在地上', () => {
    const b = at(0, 2, 0)
    const events = run(b, 600)
    expect(events.filter((e) => e.ground).length).toBeGreaterThan(2)
    expect(ballAtRest(b, FOOTBALL_BALL)).toBe(true)
    expect(b.y).toBe(FOOTBALL_BALL.radius)
  })
  it('滾動的球因摩擦停下', () => {
    const b = at(0, FOOTBALL_BALL.radius, 0, 3, 0, 0)
    run(b, 600)
    expect(ballAtRest(b, FOOTBALL_BALL)).toBe(true)
    expect(b.x).toBeGreaterThan(2)
    expect(b.x).toBeLessThan(6)
  })
  it('撞牆彈回、不會出界', () => {
    const b = at(15, 1, 0, 25, 3, 20)
    for (let i = 0; i < 900; i++) {
      stepBall(b, BALL_DT, FOOTBALL_BALL, FOOTBALL_COURT)
      expect(Math.abs(b.x)).toBeLessThanOrEqual(18)
      expect(Math.abs(b.z)).toBeLessThanOrEqual(12)
      expect(b.y).toBeLessThanOrEqual(8)
    }
  })
  it('從正面滾進球門：回報穿過球門線，被背網擋下', () => {
    const b = at(11, FOOTBALL_BALL.radius, 0.5, 8, 0, 0)
    const events = run(b, 300)
    expect(events.find((e) => e.crossX)?.crossX).toMatchObject({ at: 12.5, dir: 1 })
    expect(events.some((e) => e.net)).toBe(true)
    expect(b.x).toBeGreaterThan(12.5)
    expect(b.x).toBeLessThan(13.5)
  })
  it('從球門後面踢向背網：進不去', () => {
    const b = at(16, FOOTBALL_BALL.radius, 0, -10, 0, 0)
    const events = run(b, 300)
    expect(events.every((e) => !e.crossX)).toBe(true)
    expect(b.x).toBeGreaterThan(13.5)
  })
  it('從側面踢向側網：進不去', () => {
    const b = at(13, FOOTBALL_BALL.radius, 4, 0, 0, -10)
    run(b, 300)
    expect(b.z).toBeGreaterThan(1.5)
  })
  it('打中門柱彈開', () => {
    const b = at(11, FOOTBALL_BALL.radius, 1.5, 10, 0, 0)
    run(b, 30)
    expect(b.vx).toBeLessThan(0)
  })
  it('球速不超過上限', () => {
    const b = at(0, 1, 0, 100, 0, 0)
    stepBall(b, BALL_DT, FOOTBALL_BALL, FOOTBALL_COURT)
    expect(Math.hypot(b.vx, b.vy, b.vz)).toBeLessThanOrEqual(30 + 1e-9)
  })
})

describe('stepBall：籃框與籃板', () => {
  const run2 = (b: Ball, steps: number) => {
    const evs: StepEvents[] = []
    for (let i = 0; i < steps; i++) evs.push(stepBall(b, BALL_DT, BASKETBALL_BALL, BASKETBALL_COURT))
    return evs
  }
  it('沒有圓環與方塊的球場：事件不會出現這三個欄位', () => {
    const ev = stepBall(at(0, 2, 0), BALL_DT, FOOTBALL_BALL, FOOTBALL_COURT)
    expect('ringDown' in ev || 'rim' in ev || 'board' in ev).toBe(false)
  })
  it('由上往下穿過環內（離軸 0.05）：ringDown 回報那個框，且沒有碰框', () => {
    const b = at(12.375, 5, 0)
    const hits = run2(b, 100).filter((e) => e.ringDown !== undefined)
    expect(hits.length).toBe(1)
    expect(hits[0]!.ringDown).toBe(0)
    expect(hits[0]!.rim).toBeUndefined()
  })
  it('穿過點離軸剛好 R 以外：不算（<R 才算）；與環心同一高度的步才判斷', () => {
    // 離軸 0.5：完全沒碰到管，直接落下
    const b = at(12.425 - 0.5, 5, 0)
    expect(run2(b, 100).some((e) => e.ringDown !== undefined || e.rim)).toBe(false)
  })
  it('由下往上穿過環：不回報 ringDown', () => {
    const b = at(12.575, 1, 0, -0.5, 8, 0)
    expect(run2(b, 40).some((e) => e.ringDown !== undefined)).toBe(false)
    expect(b.y).toBeGreaterThan(3.05)
  })
  it('球心正好在環軸上：圓環不處理（避免除以零），照樣落下並回報進籃', () => {
    const b = at(12.425, 5, 0)
    const evs = run2(b, 100)
    expect(evs.filter((e) => e.ringDown === 0).length).toBe(1)
    expect(evs.some((e) => e.rim)).toBe(false)
  })
  it('籃板：往 +x 的球撞上板面彈回（vx 變負），回報 board', () => {
    const b = at(12, 3.5, 0, 6, 0, 0)
    const evs = run2(b, 20)
    expect(evs.some((e) => e.board)).toBe(true)
    expect(b.vx).toBeLessThan(0)
  })
  it('高速（20、30 m/s）的球撞籃板：一步穿過中面也會擋在進來那一面並彈回，不會穿過去', () => {
    for (const v of [20, 30]) {
      const b = at(9, 3.5, 0.3, v, 0, 0)
      const evs = run2(b, 30)
      expect(evs.some((e) => e.board), `v = ${v}`).toBe(true)
      expect(b.x, `v = ${v}`).toBeLessThan(12.8)
    }
  })
  it('穿過中面但穿過點在板外（z = 1.2 > 0.9）：不算掃掠命中，球照樣飛過去', () => {
    const b = at(9, 3.5, 1.2, 30, 0, 0)
    const evs = run2(b, 30)
    expect(evs.some((e) => e.board)).toBe(false)
    expect(b.x).toBeGreaterThan(13)
  })
  it('球心在板裡（從上面落進去）：往上推出板頂', () => {
    const b = at(12.8, 4.0, 0, 0, 0, 0)
    const evs = run2(b, 2)
    expect(evs[0]!.board).toBe(true)
    expect(b.y).toBeGreaterThanOrEqual(4.025 + 0.12 - 1e-9)
  })
})

interface Case {
  name: string
  /** 省略視為 football。 */
  kind?: 'football' | 'shuttle' | 'volleyball' | 'basketball' | 'dodgeball'
  ball: Ball
  steps: number
  expected?: { ball: Ball; events: Array<StepEvents & { step: number }> }
}
const FIXTURE = new URL('../../../../server/tests/ball-script.json', import.meta.url)

describe('共用固定資料 ball-script.json', () => {
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; params: unknown; court: unknown; cases: Case[] }
  const play = (c: Case) => {
    const ball = { ...c.ball }
    const [params, court] =
      c.kind === 'shuttle'
        ? [SHUTTLE, BADMINTON_COURT]
        : c.kind === 'volleyball'
          ? [VOLLEYBALL_BALL, VOLLEYBALL_COURT]
          : c.kind === 'basketball'
            ? [BASKETBALL_BALL, BASKETBALL_COURT]
            : c.kind === 'dodgeball'
              ? [DODGEBALL_BALL, DODGEBALL_COURT]
              : [FOOTBALL_BALL, FOOTBALL_COURT]
    return { events: run(ball, c.steps, params, court), ball }
  }
  if (process.env.UPDATE_FIXTURES === '1') {
    it('寫回預期結果', () => {
      file.params = { football: FOOTBALL_BALL, shuttle: SHUTTLE, volleyball: VOLLEYBALL_BALL, basketball: BASKETBALL_BALL, dodgeball: DODGEBALL_BALL }
      file.court = { football: FOOTBALL_COURT, badminton: BADMINTON_COURT, volleyball: VOLLEYBALL_COURT, basketball: BASKETBALL_COURT, dodgeball: DODGEBALL_COURT }
      for (const c of file.cases) c.expected = play(c)
      writeFileSync(FIXTURE, JSON.stringify(file, null, 1) + '\n')
    })
    return
  }
  it('參數與場地和程式裡的相同（Rust 也比對自己的常數）', () => {
    expect(file.params).toEqual({ football: FOOTBALL_BALL, shuttle: SHUTTLE, volleyball: VOLLEYBALL_BALL, basketball: BASKETBALL_BALL, dodgeball: DODGEBALL_BALL })
    expect(file.court).toEqual(JSON.parse(JSON.stringify({ football: FOOTBALL_COURT, badminton: BADMINTON_COURT, volleyball: VOLLEYBALL_COURT, basketball: BASKETBALL_COURT, dodgeball: DODGEBALL_COURT })))
    expect(file.cases.length).toBeGreaterThanOrEqual(8)
    expect(file.cases.filter((c) => c.kind === 'shuttle').length).toBeGreaterThanOrEqual(6)
    expect(file.cases.filter((c) => c.kind === 'volleyball').length).toBeGreaterThanOrEqual(5)
    expect(file.cases.filter((c) => c.kind === 'basketball').length).toBeGreaterThanOrEqual(10)
    expect(file.cases.filter((c) => c.kind === 'dodgeball').length).toBeGreaterThanOrEqual(5)
    // 籃框與籃板的事件都要鎖住：進籃（兩個框）、碰框、碰板
    const evs = file.cases.flatMap((c) => c.expected!.events)
    expect(new Set(evs.map((e) => e.ringDown).filter((x) => x !== undefined))).toEqual(new Set([0, 1]))
    expect(evs.some((e) => e.rim)).toBe(true)
    expect(evs.some((e) => e.board)).toBe(true)
  })
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = play(c)
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) expect(Math.abs(r.ball[k] - c.expected!.ball[k]), k).toBeLessThan(1e-6)
    const key = (e: StepEvents & { step: number }) => [e.step, e.ground, e.net, e.crossX?.at ?? null, e.crossX?.dir ?? null, e.ringDown ?? null, e.rim ?? false, e.board ?? false]
    expect(r.events.map(key)).toEqual(c.expected!.events.map(key))
    r.events.forEach((e, i) => {
      const want = c.expected!.events[i]!.crossX
      if (e.crossX && want) {
        expect(Math.abs(e.crossX.y - want.y)).toBeLessThan(1e-6)
        expect(Math.abs(e.crossX.z - want.z)).toBeLessThan(1e-6)
      }
    })
  })
})
