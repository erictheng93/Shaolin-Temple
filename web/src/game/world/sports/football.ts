// 足球規則。設計見 docs/superpowers/specs/2026-11-29-arena-sports-01-football-design.md。
// 時間一律以步數計（一步 BALL_DT = 1/60 秒），不讀時鐘，所以同樣的輸入一定得到同樣的結果。
import BALLS from '../../../../../shared/balls.json' with { type: 'json' }
import { BALL_DT, stepBall, type Ball, type BallParams } from '../ball.ts'
import { FOOTBALL, FOOTBALL_COURT } from '../courts.ts'
import type { Outcome, PlayerView, Sport, SportBall } from './types.ts'

export const FOOTBALL_BALL: BallParams = BALLS.football
/** 人的碰撞半徑，同 world/collide.ts 的 BODY_RADIUS。 */
const BODY_RADIUS = 0.3
/** 帶球：球被推出去的速度是玩家速度的幾倍。 */
export const DRIBBLE_BOOST = 1.15
/** 帶球只碰得到這個高度以下的球。 */
export const DRIBBLE_MAX_Y = 0.5
export const KICK_REACH = 1.2
export const KICK_MAX_Y = 1.0
/** 出腳方向兩側各 70° 內（cos 70°）。 */
export const KICK_CONE_COS = 0.3420201433256687
export const KICK_SPEED = 12
export const KICK_LIFT = 2.5
/** 延遲補償：保留球最近 300 ms（18 步）的位置。 */
export const TRAIL_STEPS = 18
/** 開球前、回到中圈後凍結 1 秒。 */
export const FREEZE_STEPS = 60
/** 開球只給龍隊的時間（從凍結結束起 8 秒）。 */
export const KICKOFF_STEPS = 480
/** 從開賽算起，只有龍隊碰得到中圈的球的最長時間（毫秒）：凍結加開球。 */
export const KICKOFF_MS = (FREEZE_STEPS + KICKOFF_STEPS) * BALL_DT * 1000
/** 進球後球留在網裡 2 秒才回中圈。 */
export const GOAL_STEPS = 120
/** 最後碰球的人在 10 秒內才算進球者。 */
export const SCORER_STEPS = 600
/** 球超過 20 秒沒人碰而且不在場地內就回中圈。 */
export const STUCK_STEPS = 1200

/**
 * 帶球：玩家的圓碰到球時把球推到圓外，沿連線方向的速度取「球原本的、玩家速度 × DRIBBLE_BOOST、0」三者最大值
 * （所以迎面滾來的球會被停下，剛踢出去比人快的球不會被拉回來），切線方向的速度不變。回傳有沒有碰到。
 * 前端拿它做本機預測（遠端玩家不預測）。
 */
export function dribble(b: Ball, p: { x: number; z: number; vx: number; vz: number }, radius: number): boolean {
  if (b.y >= DRIBBLE_MAX_Y) return false
  const dx = b.x - p.x
  const dz = b.z - p.z
  const d = Math.sqrt(dx * dx + dz * dz)
  const min = BODY_RADIUS + radius
  if (d >= min) return false
  const nx = d < 1e-9 ? 1 : dx / d
  const nz = d < 1e-9 ? 0 : dz / d
  b.x = p.x + nx * min
  b.z = p.z + nz * min
  const vn = b.vx * nx + b.vz * nz
  let want = (p.vx * nx + p.vz * nz) * DRIBBLE_BOOST
  if (want < 0) want = 0
  if (vn < want) {
    b.vx += (want - vn) * nx
    b.vz += (want - vn) * nz
  }
  return true
}

type Phase = 'kickoff' | 'open' | 'goal'

export class Football implements Sport {
  readonly balls: SportBall[] = [{ id: 0, x: 0, y: FOOTBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, frozen: true, holder: 0xff }]
  private phase: Phase = 'kickoff'
  private freeze = FREEZE_STEPS
  private kickoffLeft = KICKOFF_STEPS
  private goalLeft = 0
  /** 最後碰球的人與之後過了幾步。 */
  private toucher: { id: string; team: number } | null = null
  private sinceTouch = 0
  /** 球最近的位置，新的在後面。 */
  private trail: Array<{ x: number; y: number; z: number }> = []
  /** 上一步帶球之前球的位置：帶球是直接移動球，下一步從這裡算網與球門線，才不會推穿背網或推過門線不算分。 */
  private pushedFrom: { x: number; y: number; z: number } | null = null

  private get ball(): SportBall {
    return this.balls[0]!
  }

  private toCentre(): void {
    Object.assign(this.ball, { x: 0, y: FOOTBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, frozen: true })
    this.freeze = FREEZE_STEPS
    this.phase = 'open'
    this.trail = []
    this.sinceTouch = 0
    this.pushedFrom = null
  }

  private canTouch(team: number): boolean {
    if (team !== 1 && team !== 2) return false
    return this.phase === 'open' || (this.phase === 'kickoff' && team === 1)
  }

  private touched(who: PlayerView): void {
    this.toucher = { id: who.id, team: who.team }
    this.sinceTouch = 0
    if (this.phase === 'kickoff') this.phase = 'open'
  }

  step(players: ReadonlyArray<PlayerView>): Outcome[] {
    const b = this.ball
    if (this.freeze > 0) {
      this.freeze--
      if (this.freeze === 0) b.frozen = false
      return []
    }
    const ev = stepBall(b, BALL_DT, FOOTBALL_BALL, FOOTBALL_COURT, this.pushedFrom ?? b)
    this.pushedFrom = null
    this.sinceTouch++
    if (this.phase === 'goal') {
      if (--this.goalLeft === 0) this.toCentre()
      return []
    }
    const out: Outcome[] = []
    const c = ev.crossX
    if (c && c.dir * c.at > 0 && Math.abs(c.z) < FOOTBALL.goalHalfWidth - FOOTBALL_BALL.radius && c.y < FOOTBALL.goalHeight - FOOTBALL_BALL.radius) {
      // 進了 +x 的球門（龍隊守）是虎隊得分
      const side = c.at > 0 ? 1 : 0
      const t = this.toucher !== null && this.sinceTouch <= SCORER_STEPS ? this.toucher : null
      if (t && t.team - 1 !== side) out.push({ t: 'score', side, reason: 'own_goal' })
      else out.push(t ? { t: 'score', side, by: t.id, reason: 'goal' } : { t: 'score', side, reason: 'goal' })
      this.phase = 'goal'
      this.goalLeft = GOAL_STEPS
      this.trail = []
      return out
    }
    const before = { x: b.x, y: b.y, z: b.z }
    for (const p of players) {
      if (this.canTouch(p.team) && dribble(b, p, FOOTBALL_BALL.radius)) {
        this.touched(p)
        this.pushedFrom = before
      }
    }
    if (this.phase === 'kickoff' && --this.kickoffLeft === 0) this.phase = 'open'
    if (this.sinceTouch > STUCK_STEPS && (Math.abs(b.x) > FOOTBALL.halfLength || Math.abs(b.z) > FOOTBALL.halfWidth)) {
      this.toCentre()
      return out
    }
    this.trail.push({ x: b.x, y: b.y, z: b.z })
    if (this.trail.length > TRAIL_STEPS) this.trail.shift()
    return out
  }

  action(who: PlayerView, action: string, dir: number): string | null {
    if (action !== 'kick') return 'wrong_sport'
    if (who.team !== 1 && who.team !== 2) return 'no_team'
    const b = this.ball
    if (b.frozen || !this.canTouch(who.team)) return 'out_of_reach'
    const fx = Math.sin(dir)
    const fz = Math.cos(dir)
    // 由新到舊找軌跡上第一個踢得到的點；通常就是現在的位置，網路慢的人才會用到較舊的點
    for (let i = this.trail.length; i >= 0; i--) {
      const q = i === this.trail.length ? b : this.trail[i]!
      if (q.y >= KICK_MAX_Y) continue
      const dx = q.x - who.x
      const dz = q.z - who.z
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d > KICK_REACH) continue
      if (d > 1e-9 && (dx * fx + dz * fz) / d < KICK_CONE_COS) continue
      Object.assign(b, { x: q.x, y: q.y, z: q.z, vx: fx * KICK_SPEED, vy: KICK_LIFT, vz: fz * KICK_SPEED })
      this.pushedFrom = null
      this.touched(who)
      return null
    }
    return 'out_of_reach'
  }
}
