// 羽球規則。設計見 docs/superpowers/specs/2026-11-29-arena-sports-03-badminton-design.md。
// 時間一律以步數計（一步 BALL_DT = 1/60 秒），不讀時鐘。出球的初速由擊球點的高度與離網距離以算式直接算出（shotSpeed，不做落點反推的迭代），三邊才容易一致。
import BALLS from '../../../../../shared/balls.json' with { type: 'json' }
import { BALL_DT, stepBall, type BallParams } from '../ball.ts'
import { BADMINTON, BADMINTON_COURT } from '../courts.ts'
import type { Outcome, PlayerView, Sport, SportBall } from './types.ts'

export const SHUTTLE: BallParams = BALLS.shuttle
/** hold 的編號：羽球拍。 */
export const ITEM_RACKET = 1
/** 離球拍架中心這麼近才能拿／放。 */
export const RACK_REACH = 1.5
/** 擊球：水平距離與高度範圍；跳起來時上限放寬。 */
export const HIT_REACH = 1.6
export const HIT_MIN_Y = 0.1
export const HIT_MAX_Y = 2.7
export const HIT_MAX_Y_JUMP = 3.1
/** 擊球點低於這個高度是挑球，低於 SMASH_Y 是平抽，再高是殺球。 */
export const LIFT_Y = 1.0
export const SMASH_Y = 2.3
export type ShotKind = 'lift' | 'drive' | 'smash'
/** 離網這麼遠（公尺）以上，出球初速就不再增加。 */
export const SHOT_FAR = 6

/**
 * 出球初速（水平 h、垂直 v，m/s）：依種類、擊球點離網的距離 d 與高度 y。離網越遠打得越用力，
 * 所以網前的挑球不會出界、後場的平抽與殺球過得了網（數值以模擬調過：各種距離與高度都過網並落在場內，只有貼網 0.4 公尺內又很低的球過不去）。
 * 挑球：高弧線；平抽：擊球點越低（低於 1.8）越往上帶；殺球：網前往下壓、後場接近平飛。
 */
export function shotSpeed(kind: ShotKind, d: number, y: number): { h: number; v: number } {
  let t = d / SHOT_FAR
  if (t < 0) t = 0
  else if (t > 1) t = 1
  if (kind === 'lift') return { h: 6 + 16 * t, v: 17 + 3 * t }
  if (kind === 'drive') {
    let low = 1.8 - y
    if (low < 0) low = 0
    else if (low > 1) low = 1
    return { h: 11 + 10 * t, v: 3 + 2.5 * t + low * 7 }
  }
  let reach = 2.7 - y
  if (reach < 0) reach = 0
  else if (reach > 0.5) reach = 0.5
  return { h: 18 + 7 * t, v: -7 + 9 * t + reach * 3 }
}
/** 瞄準輔助：挑球與平抽的方向往對方半場中心拉這個比例；出手方向與它的夾角在 60° 內（cos ≥ 0.5）才拉。發球不看 dir，直接朝對方半場中心。 */
export const AIM_PULL = 0.3
export const AIM_CONE_COS = 0.5
/** 延遲補償：保留球最近 300 ms（18 步）的位置。 */
export const TRAIL_STEPS = 18
/** 發球方 8 秒沒發，而且對方有人拿著球拍：發球權換給對方（球移到對方的發球位）。 */
export const SERVE_OPEN_STEPS = 480
/** 發球方有隊員、但還沒有人拿球拍時，最多等 30 秒才開始上面的倒數（開賽時大家正走去拿拍）；有上限，對方才不會被不拿拍的人卡住。 */
export const SERVE_ARM_STEPS = 1800
/** 同一隊在上一次擊球後這麼多步（0.5 秒）內再擊，當作沒打到而不是連擊失分（連按兩下、兩個隊友同時按，不該直接送分）。 */
export const REHIT_GRACE_STEPS = 30
/** 每一分結束後球停在落點 2 秒。 */
export const DEAD_STEPS = 120

type Phase = 'serve' | 'rally' | 'dead'

export class Badminton implements Sport {
  readonly balls: SportBall[] = [{ id: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, frozen: true, holder: 0xff }]
  private phase: Phase = 'serve'
  /** 發球方（0 龍、1 虎）。開賽是龍隊。 */
  private server = 0
  private serveLeft = SERVE_OPEN_STEPS
  private armLeft = SERVE_ARM_STEPS
  private deadLeft = 0
  /** 這一球最後擊球的人。 */
  private last: { id: string; team: number } | null = null
  /** 上一次擊球後過了幾步。 */
  private sinceHit = 0
  private trail: Array<{ x: number; y: number; z: number }> = []
  /** 手上有球拍的人（id），依拿的先後。 */
  private holders: string[] = []
  /** action() 產生、下一步回報的結果。 */
  private queued: Outcome[] = []

  constructor() {
    this.toServe(0)
  }

  private get ball(): SportBall {
    return this.balls[0]!
  }

  /** 球懸在 side 那一隊的發球位（龍隊在 +x）。 */
  private toServe(side: number): void {
    Object.assign(this.ball, { x: side === 0 ? BADMINTON.serveX : -BADMINTON.serveX, y: BADMINTON.serveY, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
    this.phase = 'serve'
    this.server = side
    this.serveLeft = SERVE_OPEN_STEPS
    this.armLeft = SERVE_ARM_STEPS
    this.last = null
    this.trail = []
  }

  /** 這一分結束：side 得分。球繼續照物理落地、停住，DEAD_STEPS 後到得分方的發球位。 */
  private point(side: number, reason: string, by?: string): Outcome {
    this.phase = 'dead'
    this.deadLeft = DEAD_STEPS
    this.server = side
    this.trail = []
    return by === undefined ? { t: 'score', side, reason } : { t: 'score', side, by, reason }
  }

  step(players: ReadonlyArray<PlayerView>): Outcome[] {
    const out = this.queued
    this.queued = []
    // 不在場上的人（離開演武場、斷線）手上的球拍回到池子；他們的 hold 由主機（房間）自己清成 0 並廣播，規則不回報。
    // 改成觀戰的人還在場上但按不了 grab（no_team），由規則歸還並回報 hold 0
    this.holders = this.holders.filter((id) => {
      const p = players.find((q) => q.id === id)
      if (p && p.team === 0) out.push({ t: 'hold', id, item: 0 })
      return p !== undefined && p.team !== 0
    })
    const b = this.ball
    if (this.phase === 'serve') {
      const mine = players.filter((p) => p.team - 1 === this.server)
      if (this.armLeft > 0 && mine.length > 0 && !mine.some((p) => this.holders.includes(p.id))) {
        this.armLeft--
        this.serveLeft = SERVE_OPEN_STEPS
        return out
      }
      // 發球方一直不發：對方有人拿著球拍才換對方發，否則重新倒數（一個人練習時球不會每 8 秒跳到對面）
      if (--this.serveLeft === 0) {
        const other = 1 - this.server
        if (players.some((p) => p.team - 1 === other && this.holders.includes(p.id))) this.toServe(other)
        else this.serveLeft = SERVE_OPEN_STEPS
      }
      return out
    }
    stepBall(b, BALL_DT, SHUTTLE, BADMINTON_COURT)
    this.sinceHit++
    if (this.phase === 'dead') {
      if (--this.deadLeft === 0) this.toServe(this.server)
      return out
    }
    if (b.y <= SHUTTLE.radius + 1e-9) {
      // 落地：場內算守那一邊的隊失分；場外算最後擊球的那一隊失分
      const inside = Math.abs(b.x) <= BADMINTON.halfLength && Math.abs(b.z) <= BADMINTON.halfWidth
      const hitter = this.last
      if (inside) {
        const side = b.x > 0 ? 1 : 0
        out.push(this.point(side, 'rally', hitter && hitter.team - 1 === side ? hitter.id : undefined))
      } else {
        out.push(this.point(hitter && hitter.team === 1 ? 1 : 0, 'out'))
      }
      return out
    }
    this.trail.push({ x: b.x, y: b.y, z: b.z })
    if (this.trail.length > TRAIL_STEPS) this.trail.shift()
    return out
  }

  action(who: PlayerView, action: string, dir: number): string | null {
    if (action !== 'hit' && action !== 'grab') return 'wrong_sport'
    if (who.team !== 1 && who.team !== 2) return 'no_team'
    return action === 'grab' ? this.grab(who) : this.hit(who, dir)
  }

  private grab(who: PlayerView): string | null {
    if (!BADMINTON.racks.some((r) => Math.sqrt((who.x - r.x) * (who.x - r.x) + (who.z - r.z) * (who.z - r.z)) <= RACK_REACH)) return 'out_of_reach'
    const i = this.holders.indexOf(who.id)
    if (i >= 0) {
      this.holders.splice(i, 1)
      this.queued.push({ t: 'hold', id: who.id, item: 0 })
      return null
    }
    if (this.holders.length >= BADMINTON.rackets) return 'empty'
    this.holders.push(who.id)
    this.queued.push({ t: 'hold', id: who.id, item: ITEM_RACKET })
    return null
  }

  private hit(who: PlayerView, dir: number): string | null {
    if (!this.holders.includes(who.id)) return 'no_racket'
    if (this.phase === 'dead') return 'out_of_reach'
    const b = this.ball
    const side = who.team - 1
    const serving = this.phase === 'serve'
    if (serving && side !== this.server) return 'out_of_reach'
    const maxY = who.jumped ? HIT_MAX_Y_JUMP : HIT_MAX_Y
    // 由新到舊找軌跡上第一個打得到的點（發球時只有懸停的那一點）
    for (let i = this.trail.length; i >= 0; i--) {
      const q = i === this.trail.length ? b : this.trail[i]!
      if (q.y < HIT_MIN_Y || q.y > maxY) continue
      const dx = q.x - who.x
      const dz = q.z - who.z
      if (Math.sqrt(dx * dx + dz * dz) > HIT_REACH) continue
      if (!serving && this.last !== null && this.last.team === who.team) {
        if (this.sinceHit < REHIT_GRACE_STEPS) return 'out_of_reach'
        // 同一隊連續擊第二次：失分，球不改向
        this.queued.push(this.point(1 - side, 'fault'))
        return null
      }
      const kind: ShotKind = serving || q.y < LIFT_Y ? 'lift' : q.y < SMASH_Y ? 'drive' : 'smash'
      // 發球一律用最大力（高遠球，落在對方後場）
      const shot = shotSpeed(kind, serving ? SHOT_FAR : q.x < 0 ? -q.x : q.x, q.y)
      let fx = Math.sin(dir)
      let fz = Math.cos(dir)
      if (kind !== 'smash') {
        // 往對方半場中心拉
        let tx = (side === 0 ? -BADMINTON.halfLength / 2 : BADMINTON.halfLength / 2) - q.x
        let tz = -q.z
        const td = Math.sqrt(tx * tx + tz * tz)
        if (td > 1e-9) {
          tx /= td
          tz /= td
          if (serving) {
            // 發球不看面向：從球拍架走過來時面向邊線，照 dir 發會直接出界
            fx = tx
            fz = tz
          } else if (fx * tx + fz * tz >= AIM_CONE_COS) {
            fx = fx * (1 - AIM_PULL) + tx * AIM_PULL
            fz = fz * (1 - AIM_PULL) + tz * AIM_PULL
            const fd = Math.sqrt(fx * fx + fz * fz)
            fx /= fd
            fz /= fd
          }
        }
      }
      Object.assign(b, { x: q.x, y: q.y, z: q.z, vx: fx * shot.h, vy: shot.v, vz: fz * shot.h, frozen: false })
      this.last = { id: who.id, team: who.team }
      this.sinceHit = 0
      this.phase = 'rally'
      this.trail = []
      return null
    }
    return 'out_of_reach'
  }
}
