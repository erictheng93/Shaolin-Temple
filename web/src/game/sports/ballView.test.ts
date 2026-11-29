import { describe, expect, it } from 'vitest'
import { NO_HOLDER, type BallWireState } from '../net/binaryFrame'
import { BALL_DT, stepBall } from '../world/ball'
import { FOOTBALL_COURT } from '../world/courts'
import { FOOTBALL_BALL } from '../world/sports/football'
import { BallView, CATCH_UP_STEPS } from './ballView'

const P = FOOTBALL_BALL
const C = FOOTBALL_COURT
const STEP_MS = BALL_DT * 1000
const wire = (o: Partial<BallWireState> = {}): BallWireState => ({ id: 0, frozen: false, holder: NO_HOLDER, x: 0, y: P.radius, z: 0, vx: 0, vy: 0, vz: 0, ...o })
const stepped = (w: BallWireState, n: number) => {
  const b = { x: w.x, y: w.y, z: w.z, vx: w.vx, vy: w.vy, vz: w.vz }
  for (let i = 0; i < n; i++) stepBall(b, BALL_DT, P, C)
  return b
}

describe('BallView', () => {
  it('第一幀直接放到定位，並從幀的時間補到現在', () => {
    const v = new BallView()
    const w = wire({ vx: 6 })
    v.onFrame(1000, [w], 1000 + 6 * STEP_MS + 1, P, C)
    const want = stepped(w, 6)
    const shown = v.step(0, P, C)[0]!
    expect(shown.x).toBeCloseTo(want.x, 9)
    expect(v.balls[0]!.ox).toBe(0)
  })

  it('最多補 15 步', () => {
    const v = new BallView()
    const w = wire({ vx: 6 })
    v.onFrame(0, [w], 2000, P, C)
    expect(v.balls[0]!.sim.x).toBeCloseTo(stepped(w, CATCH_UP_STEPS).x, 9)
  })

  it('差距小於 1 公尺：顯示位置先不動，約 100 ms 內滑到新的位置', () => {
    const v = new BallView()
    v.onFrame(0, [wire({ x: 2 })], 0, P, C)
    v.onFrame(0, [wire({ x: 2.5 })], 0, P, C)
    expect(v.step(0, P, C)[0]!.x).toBeCloseTo(2, 9)
    expect(v.step(0.05, P, C)[0]!.x).toBeGreaterThan(2.3)
    // 100 ms 後剩下不到 5%
    expect(2.5 - v.step(0.05, P, C)[0]!.x).toBeLessThan(0.5 * 0.05)
  })

  it('差距 1 公尺以上直接跳過去', () => {
    const v = new BallView()
    v.onFrame(0, [wire({ x: 2 })], 0, P, C)
    v.onFrame(0, [wire({ x: 3.2 })], 0, P, C)
    expect(v.step(0, P, C)[0]!.x).toBeCloseTo(3.2, 9)
  })

  it('凍結的球不外插、不預測；會動的球每步都呼叫預測', () => {
    const v = new BallView()
    let pushes = 0
    v.onFrame(0, [wire({ vx: 5, frozen: true })], 100, P, C, () => pushes++)
    v.step(0.1, P, C, () => pushes++)
    expect(v.balls[0]!.sim.x).toBe(0)
    expect(pushes).toBe(0)
    v.onFrame(0, [wire({ vx: 5 })], 2 * STEP_MS, P, C, () => pushes++)
    expect(pushes).toBe(2)
    v.step(3 * STEP_MS / 1000 + 1e-6, P, C, () => pushes++)
    expect(pushes).toBe(5)
  })

  it('幀裡沒有的球就移除', () => {
    const v = new BallView()
    v.onFrame(0, [wire(), wire({ id: 1, x: 1 })], 0, P, C)
    v.onFrame(0, [wire({ id: 1, x: 1 })], 0, P, C)
    expect(v.step(0, P, C).map((b) => b.x)).toEqual([1])
  })
})
