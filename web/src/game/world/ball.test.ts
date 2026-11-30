/// <reference types="node" />
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BALL_DT, ballAtRest, stepBall, type Ball, type BallParams, type Court, type StepEvents } from './ball'
import { BADMINTON_COURT, FOOTBALL_COURT, VOLLEYBALL_COURT } from './courts'
import { SHUTTLE } from './sports/badminton'
import { FOOTBALL_BALL } from './sports/football'
import { VOLLEYBALL_BALL } from './sports/volleyball'

const at = (x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): Ball => ({ x, y, z, vx, vy, vz })
const run = (b: Ball, steps: number, params: BallParams = FOOTBALL_BALL, court: Court = FOOTBALL_COURT) => {
  const events: Array<StepEvents & { step: number }> = []
  for (let i = 0; i < steps; i++) {
    const ev = stepBall(b, BALL_DT, params, court)
    if (ev.ground || ev.net || ev.crossX) events.push({ step: i, ...ev })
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

interface Case {
  name: string
  /** 省略視為 football。 */
  kind?: 'football' | 'shuttle' | 'volleyball'
  ball: Ball
  steps: number
  expected?: { ball: Ball; events: Array<StepEvents & { step: number }> }
}
const FIXTURE = new URL('../../../../server/tests/ball-script.json', import.meta.url)

describe('共用固定資料 ball-script.json', () => {
  const file = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { _comment: string; params: unknown; court: unknown; cases: Case[] }
  const play = (c: Case) => {
    const ball = { ...c.ball }
    const [params, court] = c.kind === 'shuttle' ? [SHUTTLE, BADMINTON_COURT] : c.kind === 'volleyball' ? [VOLLEYBALL_BALL, VOLLEYBALL_COURT] : [FOOTBALL_BALL, FOOTBALL_COURT]
    return { events: run(ball, c.steps, params, court), ball }
  }
  if (process.env.UPDATE_FIXTURES === '1') {
    it('寫回預期結果', () => {
      file.params = { football: FOOTBALL_BALL, shuttle: SHUTTLE, volleyball: VOLLEYBALL_BALL }
      file.court = { football: FOOTBALL_COURT, badminton: BADMINTON_COURT, volleyball: VOLLEYBALL_COURT }
      for (const c of file.cases) c.expected = play(c)
      writeFileSync(FIXTURE, JSON.stringify(file, null, 1) + '\n')
    })
    return
  }
  it('參數與場地和程式裡的相同（Rust 也比對自己的常數）', () => {
    expect(file.params).toEqual({ football: FOOTBALL_BALL, shuttle: SHUTTLE, volleyball: VOLLEYBALL_BALL })
    expect(file.court).toEqual(JSON.parse(JSON.stringify({ football: FOOTBALL_COURT, badminton: BADMINTON_COURT, volleyball: VOLLEYBALL_COURT })))
    expect(file.cases.length).toBeGreaterThanOrEqual(8)
    expect(file.cases.filter((c) => c.kind === 'shuttle').length).toBeGreaterThanOrEqual(6)
    expect(file.cases.filter((c) => c.kind === 'volleyball').length).toBeGreaterThanOrEqual(5)
  })
  it.each(file.cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = play(c)
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz'] as const) expect(Math.abs(r.ball[k] - c.expected!.ball[k]), k).toBeLessThan(1e-6)
    expect(r.events.map((e) => [e.step, e.ground, e.net, e.crossX?.at ?? null, e.crossX?.dir ?? null])).toEqual(
      c.expected!.events.map((e) => [e.step, e.ground, e.net, e.crossX?.at ?? null, e.crossX?.dir ?? null]),
    )
    r.events.forEach((e, i) => {
      const want = c.expected!.events[i]!.crossX
      if (e.crossX && want) {
        expect(Math.abs(e.crossX.y - want.y)).toBeLessThan(1e-6)
        expect(Math.abs(e.crossX.z - want.z)).toBeLessThan(1e-6)
      }
    })
  })
})
