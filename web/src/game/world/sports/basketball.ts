// 籃球規則。設計見 docs/superpowers/specs/2026-11-29-arena-sports-04-basketball-design.md（開頭有「實作時的調整」）。
// 新增「持球」：球跟著持有者走（hold = ITEM_BASKETBALL），投籃的命中由物理（籃框、籃板、ringDown）決定。
// 時間一律以步數計（一步 BALL_DT = 1/60 秒），不讀時鐘。亂數（抄球、投籃誤差）由建構時注入的 random 產生，
// 固定資料重播時餵固定的數列；只用加減乘除與開根號（方向的 sin／cos 除外），三邊才容易一致。
import BALLS from '../../../../../shared/balls.json' with { type: 'json' }
import { BALL_DT, stepBall, type BallParams } from '../ball.ts'
import { BASKETBALL, BASKETBALL_COURT } from '../courts.ts'
import type { Outcome, PlayerView, Sport, SportBall } from './types.ts'

export const BASKETBALL_BALL: BallParams = BALLS.basketball
/** hold 的編號：籃球。 */
export const ITEM_BASKETBALL = 2
/** 撿球：水平距離與高度上限（空中的傳球低於這個高度也撿得到）。 */
export const GRAB_REACH = 1.2
export const GRAB_MAX_Y = 1.6
/** 抄球：離持球者這麼近、成功機率、抄到後新的持球者這麼多步（1.5 秒）內不會被抄。 */
export const STEAL_REACH = 1.0
export const STEAL_CHANCE = 0.4
export const STEAL_GUARD_STEPS = 90
/** 開賽後這麼多步（8 秒）內只有龍隊撿得起中圈的球。 */
export const TIPOFF_STEPS = 480
/** 持球超過這麼多步（10 秒）球自動掉在腳邊。 */
export const HOLD_MAX_STEPS = 600
/** 持球時球的高度（伺服器的位置就在持有者身上；手上運球的樣子由前端自己畫）。 */
export const HOLD_Y = 0.9
/** 掉球（持球太久、持球者離場）時球往中圈滾的初速（m/s）。 */
export const DROP_SPEED = 1
/** 出手點：持有者前方 RELEASE_AHEAD，投籃高度 SHOT_Y（跳投 SHOT_Y_JUMP），傳球高度 PASS_Y。 */
export const RELEASE_AHEAD = 0.3
export const SHOT_Y = 2.1
export const SHOT_Y_JUMP = 2.5
export const PASS_Y = 1.2
/** 出手方向與對方籃框的夾角在 60° 內（cos ≥ 0.5）是投籃，否則是傳球。 */
export const SHOT_CONE_COS = 0.5
/** 投籃的出手點離框心至少這麼遠（水平）。 */
export const SHOT_MIN_D = 0.8
/** 傳球初速（水平、垂直，m/s）。 */
export const PASS_H = 9
export const PASS_V = 2
/** 投籃弧線的最高點 = SHOT_APEX + SHOT_APEX_PER_M × 離籃框的水平距離。 */
export const SHOT_APEX = 3.5
export const SHOT_APEX_PER_M = 0.2
/** 補阻力：水平初速乘上 SHOT_DRAG0 − SHOT_DRAG_Y × (y − SHOT_Y) + SHOT_DRAG1 × d + SHOT_DRAG2 × d²（以模擬擬合）。 */
export const SHOT_DRAG0 = 1.059
export const SHOT_DRAG_Y = 0.015
export const SHOT_DRAG1 = 0.0016
export const SHOT_DRAG2 = 0.0002
/** 投籃誤差（方向的弧度、初速的比例，兩者同一個標準差）：ERR_BASE + ERR_PER_M × 距離；站著不動 × ERR_STILL，跳投 × ERR_JUMP。 */
export const ERR_BASE = 0.021
export const ERR_PER_M = 0.0005
export const ERR_STILL = 0.7
export const ERR_JUMP = 0.85
/** 速度小於這個值（m/s）算站著不動。 */
export const STILL_SPEED = 0.1
/** 球穿過籃框後這麼多步（2.5 秒）回到中圈。 */
export const DEAD_STEPS = 150
/** 沒人持有的球連續這麼多步（5 秒）都高過撿得到的高度（卡在籃框與籃板之間）：回到中圈。 */
export const STUCK_STEPS = 300
/** √6：兩個均勻亂數的和減 1，乘上它之後標準差是 1。 */
const SQRT6 = 2.449489742783178

/**
 * 投籃的初速（水平 h、垂直 v，m/s）：從高度 y 出手、離籃框水平 d 公尺，球心剛好落在籃框中心（誤差為 0 時）。
 * 弧線以最高點決定（不計阻力的解析解），再把水平速度放大一點補阻力。
 */
export function shotFor(d: number, y: number): { h: number; v: number } {
  const g = BASKETBALL_BALL.gravity
  const apex = SHOT_APEX + SHOT_APEX_PER_M * d
  const v = Math.sqrt(2 * g * (apex - y))
  const t = v / g + Math.sqrt((2 * (apex - BASKETBALL.hoopY)) / g)
  return { h: (d / t) * (SHOT_DRAG0 - SHOT_DRAG_Y * (y - SHOT_Y) + SHOT_DRAG1 * d + SHOT_DRAG2 * d * d), v }
}

/** 三分弧與底角直線的交點離籃框中心往場中的距離（約 1.403 m）。 */
const THREE_ARC_FROM = Math.sqrt(BASKETBALL.threeR * BASKETBALL.threeR - BASKETBALL.threeZ * BASKETBALL.threeZ)

/** 出手位置是不是在三分線外（對 hoopX 那一個籃框）。 */
export function isThree(x: number, z: number, hoopX: number): boolean {
  const dx = x - hoopX
  // 往場中的距離不到弧與直線的交點時（底角），三分線是 |z| = threeZ 的直線，不看弧
  const along = hoopX > 0 ? -dx : dx
  return (z < 0 ? -z : z) > BASKETBALL.threeZ || (along > THREE_ARC_FROM && Math.sqrt(dx * dx + z * z) > BASKETBALL.threeR)
}

type Phase = 'tipoff' | 'open' | 'dead'

export class Basketball implements Sport {
  readonly balls: SportBall[] = [{ id: 0, x: 0, y: BASKETBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, frozen: false, holder: 0xff }]
  private phase: Phase = 'tipoff'
  private tipLeft = TIPOFF_STEPS
  private deadLeft = 0
  /** 持球者，與他已經拿了幾步。 */
  private holder: { id: string; team: number } | null = null
  private heldSteps = 0
  /** 大於 0 時目前的持球者不會被抄。 */
  private guard = 0
  /** 這一球最後投籃的人（傳球、掉球、被撿起來都會清掉）。 */
  private shooter: { id: string; team: number; three: boolean } | null = null
  private highSteps = 0
  /** action() 產生、下一步回報的結果。 */
  private queued: Outcome[] = []
  private readonly random: () => number

  /** random 回傳 [0, 1) 的均勻亂數；全部回傳 0.5 時投籃沒有誤差、抄球一定失敗。 */
  constructor(random: () => number = Math.random) {
    this.random = random
  }

  private get ball(): SportBall {
    return this.balls[0]!
  }

  private toCentre(): void {
    Object.assign(this.ball, { x: 0, y: BASKETBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, holder: 0xff })
    this.phase = 'open'
    this.shooter = null
    this.highSteps = 0
  }

  /** 球離手掉下來：以 DROP_SPEED 往中圈的方向滾（規則看不到面向；留在原地的話球會掉在人的身體裡看不到）。 */
  private release(): void {
    const b = this.ball
    const d = Math.sqrt(b.x * b.x + b.z * b.z)
    this.holder = null
    b.holder = 0xff
    b.vx = d < 1e-9 ? DROP_SPEED : (-b.x / d) * DROP_SPEED
    b.vy = 0
    b.vz = d < 1e-9 ? 0 : (-b.z / d) * DROP_SPEED
    this.highSteps = 0
  }

  private take(who: PlayerView): void {
    this.holder = { id: who.id, team: who.team }
    this.heldSteps = 0
    this.guard = 0
    this.shooter = null
    Object.assign(this.ball, { x: who.x, y: HOLD_Y, z: who.z, vx: who.vx, vy: 0, vz: who.vz, holder: who.n })
    this.queued.push({ t: 'hold', id: who.id, item: ITEM_BASKETBALL })
  }

  step(players: ReadonlyArray<PlayerView>): Outcome[] {
    const out = this.queued
    this.queued = []
    const b = this.ball
    if (this.phase === 'tipoff' && --this.tipLeft === 0) this.phase = 'open'
    if (this.guard > 0) this.guard--
    if (this.holder) {
      const id = this.holder.id
      const p = players.find((q) => q.id === id)
      if (!p) {
        // 離開演武場或斷線：球掉在最後的位置；他的 hold 由主機自己清成 0 並廣播，規則不回報
        this.release()
      } else if (p.team !== this.holder.team || ++this.heldSteps >= HOLD_MAX_STEPS) {
        // 換隊了（抄球依持球者的隊伍判斷），或拿太久
        this.release()
        out.push({ t: 'hold', id, item: 0 })
      } else {
        Object.assign(b, { x: p.x, y: HOLD_Y, z: p.z, vx: p.vx, vy: 0, vz: p.vz })
      }
      return out
    }
    const ev = stepBall(b, BALL_DT, BASKETBALL_BALL, BASKETBALL_COURT)
    if (this.phase === 'dead') {
      if (--this.deadLeft === 0) this.toCentre()
      return out
    }
    if (ev.ringDown !== undefined) {
      // rings[0]（+x）是虎隊攻的、rings[1]（−x）是龍隊攻的；只有攻這個籃框的隊投進才算分
      const side = 1 - ev.ringDown
      const s = this.shooter
      if (s && s.team - 1 === side) out.push({ t: 'score', side, by: s.id, reason: s.three ? 'basket3' : 'basket2', points: s.three ? 3 : 2 })
      this.phase = 'dead'
      this.deadLeft = DEAD_STEPS
      return out
    }
    if (b.y < GRAB_MAX_Y) this.highSteps = 0
    else if (++this.highSteps >= STUCK_STEPS) this.toCentre()
    return out
  }

  action(who: PlayerView, action: string, dir: number): string | null {
    if (action !== 'grab' && action !== 'shoot') return 'wrong_sport'
    if (who.team !== 1 && who.team !== 2) return 'no_team'
    return action === 'grab' ? this.grab(who) : this.shoot(who, dir)
  }

  private grab(who: PlayerView): string | null {
    const b = this.ball
    if (this.phase === 'dead') return 'out_of_reach'
    const dx = b.x - who.x
    const dz = b.z - who.z
    const d = Math.sqrt(dx * dx + dz * dz)
    const h = this.holder
    if (h) {
      // 抄球：只能抄對方的
      if (h.id === who.id || h.team === who.team || d > STEAL_REACH) return 'out_of_reach'
      if (this.guard > 0 || this.random() >= STEAL_CHANCE) return 'missed'
      this.queued.push({ t: 'hold', id: h.id, item: 0 })
      this.take(who)
      this.guard = STEAL_GUARD_STEPS
      return null
    }
    if (this.phase === 'tipoff' && who.team !== 1) return 'out_of_reach'
    if (d > GRAB_REACH || b.y >= GRAB_MAX_Y) return 'out_of_reach'
    this.take(who)
    this.phase = 'open'
    return null
  }

  private shoot(who: PlayerView, dir: number): string | null {
    const b = this.ball
    if (!this.holder || this.holder.id !== who.id) return 'no_ball'
    let fx = Math.sin(dir)
    let fz = Math.cos(dir)
    let x = who.x + fx * RELEASE_AHEAD
    let z = who.z + fz * RELEASE_AHEAD
    // 只看對方的籃框（龍隊攻 −x）
    const hoopX = who.team === 1 ? -BASKETBALL.hoopX : BASKETBALL.hoopX
    const tx = hoopX - x
    const tz = -z
    let d = Math.sqrt(tx * tx + tz * tz)
    this.holder = null
    b.holder = 0xff
    this.highSteps = 0
    this.queued.push({ t: 'hold', id: who.id, item: 0 })
    if (d < 1e-9 || (fx * tx + fz * tz) / d < SHOT_CONE_COS) {
      // 傳球
      this.shooter = null
      Object.assign(b, { x, y: PASS_Y, z, vx: fx * PASS_H, vy: PASS_V, vz: fz * PASS_H })
      return null
    }
    if (d < SHOT_MIN_D) {
      // 籃框正下方出手會從下面撞到框：出手點沿同一個方向退到離框心 SHOT_MIN_D
      x = hoopX - (tx / d) * SHOT_MIN_D
      z = -(tz / d) * SHOT_MIN_D
    }
    const ux = tx / d
    const uz = tz / d
    if (d < SHOT_MIN_D) d = SHOT_MIN_D
    const y = who.jumped ? SHOT_Y_JUMP : SHOT_Y
    const shot = shotFor(d, y)
    let sigma = ERR_BASE + ERR_PER_M * d
    if (Math.sqrt(who.vx * who.vx + who.vz * who.vz) < STILL_SPEED) sigma *= ERR_STILL
    if (who.jumped) sigma *= ERR_JUMP
    // 朝籃框中心出手，方向轉一個小角度（小角度近似，轉完重新正規化）、初速乘上 1 + 偏差
    const turn = (this.random() + this.random() - 1) * SQRT6 * sigma
    const power = 1 + (this.random() + this.random() - 1) * SQRT6 * sigma
    fx = ux - turn * uz
    fz = uz + turn * ux
    const fd = Math.sqrt(fx * fx + fz * fz)
    fx /= fd
    fz /= fd
    this.shooter = { id: who.id, team: who.team, three: isThree(who.x, who.z, hoopX) }
    Object.assign(b, { x, y, z, vx: fx * shot.h * power, vy: shot.v * power, vz: fz * shot.h * power })
    return null
  }
}
