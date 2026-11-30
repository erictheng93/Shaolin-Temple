// 排球規則。設計見 docs/superpowers/specs/2026-11-29-arena-sports-02-volleyball-design.md（開頭有「實作時的調整」）。
// 結構與 badminton.ts 相同（發球、擊球、落地得分），差別：不用器材、同一隊最多連擊三次、出球的弧線不同。
// 時間一律以步數計（一步 BALL_DT = 1/60 秒），不讀時鐘。出球初速由算式直接算出（shotSpeed，只用加減乘除與開根號，不迭代）。
import BALLS from '../../../../../shared/balls.json' with { type: 'json' }
import { BALL_DT, stepBall, type BallParams } from '../ball.ts'
import { VOLLEYBALL, VOLLEYBALL_COURT } from '../courts.ts'
import type { Outcome, PlayerView, Sport, SportBall } from './types.ts'

export const VOLLEYBALL_BALL: BallParams = BALLS.volleyball
/** 擊球：水平距離與高度範圍；跳起來時上限放寬。不需要面向球。 */
export const HIT_REACH = 1.3
export const HIT_MIN_Y = 0.2
export const HIT_MAX_Y = 2.6
export const HIT_MAX_Y_JUMP = 3.1
/** 朝對方打時：擊球點低於這個高度是墊球，否則是傳球；高於 SPIKE_Y（要跳）而且離網 SPIKE_D 內是扣球。 */
export const BUMP_Y = 1.3
export const SPIKE_Y = 2.6
export const SPIKE_D = 2
/** 同一隊最多連擊三次，第四次失分。 */
export const MAX_TOUCHES = 3
/** 瞄準輔助：墊球與傳球的方向往對方半場中心拉這個比例；出手方向與它的夾角在 60° 內（cos ≥ 0.5）才拉，發球一律拉。 */
export const AIM_PULL = 0.3
export const AIM_CONE_COS = 0.5
/** 延遲補償：保留球最近 300 ms（18 步）的位置。 */
export const TRAIL_STEPS = 18
/** 發球方 8 秒沒發，而且對方有隊員在場：發球權換給對方。 */
export const SERVE_OPEN_STEPS = 480
/** 同一隊在上一次擊球後這麼多步（0.5 秒）內再擊，當作沒打到（不算一次觸球）。 */
export const REHIT_GRACE_STEPS = 30
/** 每一分結束後 2 秒才回到發球位。 */
export const DEAD_STEPS = 120

/** 出手方向朝對方那一邊的分量小於這個值（側向或往後）就是短傳：給隊友的高球，不過網。 */
export const PASS_COS = 0.3

export type ShotKind = 'serve' | 'pass' | 'bump' | 'set' | 'spike'

/** 弧線：從高度 y 出手、最高點 apex、名義上水平飛 dist 公尺（不計阻力；實際會短一些，數值已把阻力算進去）。 */
function arc(y: number, apex: number, dist: number): { h: number; v: number } {
  const v = Math.sqrt(2 * VOLLEYBALL_BALL.gravity * (apex - y))
  const t = v / VOLLEYBALL_BALL.gravity + Math.sqrt((2 * apex) / VOLLEYBALL_BALL.gravity)
  return { h: dist / t, v }
}

/**
 * 出球初速（水平 h、垂直 v，m/s）：依種類、擊球點離網的距離 d 與高度 y。離網越遠打得越遠，
 * 所以從場上任何位置墊球或傳球都會過網並落在對方場內（數值以模擬調過；貼網 0.5 公尺內又低於網的球過不去）。
 * 發球：高弧線，落在對方場地中後段。扣球：往下壓，只在網前 SPIKE_D 內才有（過網時至少高出網頂約 10 公分）。
 * 短傳：約飛 2.8 公尺、滯空約 1.4 秒，讓隊友接得到。
 */
export function shotSpeed(kind: ShotKind, d: number, y: number): { h: number; v: number } {
  if (kind === 'serve') return arc(y, 5.5, 17)
  if (kind === 'pass') return arc(y, y + 1.6 > 3.4 ? y + 1.6 : 3.4, 3.2)
  if (kind === 'bump') return arc(y, 5, 5 + 1.1 * d)
  if (kind === 'set') return arc(y, y + 2.2 > 4.6 ? y + 2.2 : 4.6, 5.5 + 1.15 * d)
  let reach = 3.1 - y
  if (reach < 0) reach = 0
  else if (reach > 0.5) reach = 0.5
  let v = -2.6 + d + reach * 6
  if (v > 2) v = 2
  return { h: 12, v }
}

type Phase = 'serve' | 'rally' | 'dead'

export class Volleyball implements Sport {
  readonly balls: SportBall[] = [{ id: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, frozen: true, holder: 0xff }]
  private phase: Phase = 'serve'
  /** 發球方（0 龍、1 虎）。開賽是龍隊。 */
  private server = 0
  private serveLeft = SERVE_OPEN_STEPS
  private deadLeft = 0
  /** 這一球最後擊球的人，與他那一隊已經連續擊了幾次。 */
  private last: { id: string; team: number } | null = null
  private touches = 0
  /** 上一次擊球後過了幾步。 */
  private sinceHit = 0
  private trail: Array<{ x: number; y: number; z: number }> = []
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
    Object.assign(this.ball, { x: side === 0 ? VOLLEYBALL.serveX : -VOLLEYBALL.serveX, y: VOLLEYBALL.serveY, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
    this.phase = 'serve'
    this.server = side
    this.serveLeft = SERVE_OPEN_STEPS
    this.last = null
    this.touches = 0
    this.trail = []
  }

  /** 這一分結束：side 得分。球繼續照物理彈跳，DEAD_STEPS 後到得分方的發球位。 */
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
    const b = this.ball
    if (this.phase === 'serve') {
      // 發球方一直不發：對方有隊員在場才換對方發，否則重新倒數
      if (--this.serveLeft === 0) {
        const other = 1 - this.server
        if (players.some((p) => p.team - 1 === other)) this.toServe(other)
        else this.serveLeft = SERVE_OPEN_STEPS
      }
      return out
    }
    stepBall(b, BALL_DT, VOLLEYBALL_BALL, VOLLEYBALL_COURT)
    this.sinceHit++
    if (this.phase === 'dead') {
      if (--this.deadLeft === 0) this.toServe(this.server)
      return out
    }
    if (b.y <= VOLLEYBALL_BALL.radius + 1e-9) {
      // 落地：場內算守那一邊的隊失分；場外算最後擊球的那一隊失分
      const inside = Math.abs(b.x) <= VOLLEYBALL.halfLength && Math.abs(b.z) <= VOLLEYBALL.halfWidth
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
    if (action !== 'hit') return 'wrong_sport'
    if (who.team !== 1 && who.team !== 2) return 'no_team'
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
      const same = !serving && this.last !== null && this.last.team === who.team
      if (same) {
        if (this.sinceHit < REHIT_GRACE_STEPS) return 'out_of_reach'
        if (this.touches >= MAX_TOUCHES) {
          // 同一隊第四次擊球：失分，球不改向
          this.queued.push(this.point(1 - side, 'fault'))
          return null
        }
      }
      const d = q.x < 0 ? -q.x : q.x
      let fx = Math.sin(dir)
      let fz = Math.cos(dir)
      // 朝對方那一邊（龍隊攻 −x）的分量
      const forward = side === 0 ? -fx : fx
      const kind: ShotKind = serving ? 'serve' : forward < PASS_COS ? 'pass' : q.y >= SPIKE_Y && d <= SPIKE_D ? 'spike' : q.y < BUMP_Y ? 'bump' : 'set'
      const shot = shotSpeed(kind, d, q.y)
      if (kind !== 'spike' && kind !== 'pass') {
        // 往對方半場中心拉
        let tx = (side === 0 ? -VOLLEYBALL.halfLength / 2 : VOLLEYBALL.halfLength / 2) - q.x
        let tz = -q.z
        const td = Math.sqrt(tx * tx + tz * tz)
        if (td > 1e-9) {
          tx /= td
          tz /= td
          if (serving || fx * tx + fz * tz >= AIM_CONE_COS) {
            fx = fx * (1 - AIM_PULL) + tx * AIM_PULL
            fz = fz * (1 - AIM_PULL) + tz * AIM_PULL
            const fd = Math.sqrt(fx * fx + fz * fz)
            fx /= fd
            fz /= fd
          }
        }
      }
      Object.assign(b, { x: q.x, y: q.y, z: q.z, vx: fx * shot.h, vy: shot.v, vz: fz * shot.h, frozen: false })
      this.touches = same ? this.touches + 1 : 1
      this.last = { id: who.id, team: who.team }
      this.sinceHit = 0
      this.phase = 'rally'
      this.trail = []
      return null
    }
    return 'out_of_reach'
  }
}
