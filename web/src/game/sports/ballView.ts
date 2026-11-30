// 球的顯示狀態：伺服器幀之間以 stepBall 外插，收到新幀時以視覺位移平滑地接上。不依賴 Three.js／DOM。
// 設計見 docs/superpowers/specs/2026-11-29-arena-sports-00-foundation-design.md 第 7 節。
import { BALL_DT, stepBall, type Ball, type BallParams, type Court, type StepEvents } from '../world/ball'
import { NO_HOLDER, type BallWireState } from '../net/binaryFrame'

/** 收到幀時最多從幀的時間補幾步（250 ms），再多就不補。 */
export const CATCH_UP_STEPS = 15
/** 顯示位置與新推算位置相差這麼多（公尺）以上就直接跳過去。 */
export const SNAP_DISTANCE = 1
/** 視覺位移的衰減時間常數（秒）：約 100 ms（3τ）內歸零。 */
export const OFFSET_TAU = 1 / 30
/** 一個渲染幀最多跑幾步（GameCore 的 dt 上限 0.1 秒）。 */
const MAX_FRAME_STEPS = 6
const STEP_MS = BALL_DT * 1000

interface ShownBall {
  id: number
  /** 模擬狀態（伺服器的狀態往前推）。 */
  sim: Ball
  /** 凍結或被持有：不模擬、不預測。 */
  still: boolean
  /** 視覺位移：顯示位置 = sim + offset。 */
  ox: number
  oy: number
  oz: number
}

/** 每個模擬步之後呼叫（本機帶球預測）；凍結或被持有的球不呼叫。 */
export type BallPush = (b: Ball) => void

export class BallView {
  balls: ShownBall[] = []
  /** 還沒跑掉、不足一步的時間（秒）。 */
  private acc = 0
  private out: Array<{ x: number; y: number; z: number }> = []

  clear(): void {
    this.balls = []
    this.acc = 0
  }

  /** 收到一幀：at 是幀的伺服器時間，serverNow 是現在的伺服器時間（毫秒）。 */
  onFrame(at: number, wire: readonly BallWireState[], serverNow: number, p: BallParams, c: Court, push?: BallPush): void {
    const late = Math.max(0, serverNow - at)
    const steps = Math.min(CATCH_UP_STEPS, Math.floor(late / STEP_MS))
    const next: ShownBall[] = []
    for (const w of wire) {
      const sim: Ball = { x: w.x, y: w.y, z: w.z, vx: w.vx, vy: w.vy, vz: w.vz }
      const still = w.frozen || w.holder !== NO_HOLDER
      if (!still) {
        for (let i = 0; i < steps; i++) {
          stepBall(sim, BALL_DT, p, c)
          push?.(sim)
        }
      }
      const old = this.balls.find((b) => b.id === w.id)
      let ox = 0
      let oy = 0
      let oz = 0
      if (old) {
        const dx = old.sim.x + old.ox - sim.x
        const dy = old.sim.y + old.oy - sim.y
        const dz = old.sim.z + old.oz - sim.z
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) < SNAP_DISTANCE) {
          ox = dx
          oy = dy
          oz = dz
        }
      }
      next.push({ id: w.id, sim, still, ox, oy, oz })
    }
    this.balls = next
    // 補不完（太晚到）就不管相位；否則下一步從幀時間之後剩下的那一小段接著算
    this.acc = steps < CATCH_UP_STEPS ? (late - steps * STEP_MS) / 1000 : 0
  }

  /**
   * 每個渲染幀：以固定步長往前跑、衰減視覺位移，回傳顯示位置（同一個陣列，下一幀會被覆寫）。
   * listen 收到每一步的物理事件（籃球的打框、打板聲）；收到幀時補的步不回報，才不會重複。
   */
  step(dt: number, p: BallParams, c: Court, push?: BallPush, listen?: (ev: StepEvents, b: Ball) => void): ReadonlyArray<{ x: number; y: number; z: number }> {
    this.acc += dt
    let n = 0
    while (this.acc >= BALL_DT && n < MAX_FRAME_STEPS) {
      this.acc -= BALL_DT
      n++
      for (const b of this.balls) {
        if (b.still) continue
        const ev = stepBall(b.sim, BALL_DT, p, c)
        push?.(b.sim)
        listen?.(ev, b.sim)
      }
    }
    if (this.acc > BALL_DT) this.acc = 0
    const k = Math.exp(-dt / OFFSET_TAU)
    this.out.length = this.balls.length
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i]!
      b.ox *= k
      b.oy *= k
      b.oz *= k
      if (Math.abs(b.ox) + Math.abs(b.oy) + Math.abs(b.oz) < 1e-4) b.ox = b.oy = b.oz = 0
      const o = (this.out[i] ??= { x: 0, y: 0, z: 0 })
      o.x = b.sim.x + b.ox
      o.y = b.sim.y + b.oy
      o.z = b.sim.z + b.oz
    }
    return this.out
  }
}
