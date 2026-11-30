// 躲避球規則。設計見 docs/superpowers/specs/2026-11-29-arena-sports-05-dodgeball-design.md（開頭有「實作時的調整」）。
// 兩隊輪流進攻（龍隊先）：進攻方在外場撿球、丟球，防守方在內場躲；防守方被丟中的次數到達目標就換邊，
// 兩輪都打完後平均每次命中用時短的一隊獲勝。場上同時有兩顆球。
// 時間一律以步數計（一步 BALL_DT = 1/60 秒），不讀時鐘；回報的毫秒 = floor(步數 × 50 / 3)。只用加減乘除與開根號。
import BALLS from '../../../../../shared/balls.json' with { type: 'json' }
import { BALL_DT, stepBall, type BallParams } from '../ball.ts'
import { DODGEBALL, DODGEBALL_COURT } from '../courts.ts'
import type { Outcome, PlayerView, RoundState, Sport, SportBall } from './types.ts'

export const DODGEBALL_BALL: BallParams = BALLS.dodgeball
/** hold 的編號：躲避球。 */
export const ITEM_DODGEBALL = 3
/** 撿球：水平距離與高度上限（空中的球低於這個高度也撿得到，進攻方可以互相傳）。 */
export const GRAB_REACH = 1.2
export const GRAB_MAX_Y = 1.6
/** 持球超過這麼多步（10 秒）球自動掉落。 */
export const HOLD_MAX_STEPS = 600
/** 持球時球的高度（伺服器的位置就在持有者身上；抱在胸前的樣子由前端自己畫）。 */
export const HOLD_Y = 0.9
/** 掉球時球往場外（遠離場地中心）滾的初速（m/s）。 */
export const DROP_SPEED = 1
/** 丟球：出手點在前方 RELEASE_AHEAD、高度 THROW_Y，初速水平 THROW_H、垂直 THROW_V。 */
export const RELEASE_AHEAD = 0.3
export const THROW_Y = 1.2
export const THROW_H = 13
export const THROW_V = 2.5
/** 人是一個圓柱：半徑 BODY_R、高度 0 到 BODY_H；剛跳起來的人底部抬高 JUMP_LIFT。 */
export const BODY_R = 0.3
export const BODY_H = 1.3
export const JUMP_LIFT = 0.4
/** 打中人之後球的速度反向乘上這個值，再往上加 HIT_UP。 */
export const HIT_BOUNCE = 0.3
export const HIT_UP = 1
/** 被打中（或判出界）後這麼多步（2 秒）內不會再被算。 */
export const PROTECT_STEPS = 120
/** 防守方離開內場連續這麼多步（2 秒）算被命中一次。 */
export const OUT_STEPS = 120
/** 每一輪開始前倒數這麼多步（3 秒）。 */
export const COUNTDOWN_STEPS = 180
/** 每一輪最多計時這麼多步（10 分鐘）。 */
export const ROUND_MAX_STEPS = 36000
/** 目標次數 = min(GOAL_MAX, GOAL_PER_DEFENDER × 開始計時那一刻的防守方人數)。 */
export const GOAL_PER_DEFENDER = 10
export const GOAL_MAX = 30
/** 球這麼多步（20 秒）沒人撿也沒人丟就回到起始位置。 */
export const STUCK_STEPS = 1200
/** 兩隊平均每次命中用時相差不到這麼多毫秒算平手。 */
export const TIE_MS = 10

const stepsToMs = (steps: number): number => Math.floor((steps * 50) / 3)
/** 在內場裡（含線上）。 */
export const inInner = (x: number, z: number): boolean => (x < 0 ? -x : x) <= DODGEBALL.halfLength && (z < 0 ? -z : z) <= DODGEBALL.halfWidth

/** 一輪的結果：用時（毫秒）、目標與命中數（時間到沒打完時 hits < goal）。 */
type Done = { ms: number; goal: number; hits: number }

/**
 * 兩輪的勝負：都完成比平均每次命中用時（交叉相乘，不做除法），相差不到 TIE_MS 平手；只有一隊完成就是它；
 * 都沒完成比命中率。回傳 0 龍、1 虎、2 平手。
 */
export function winnerOf(a: Done, b: Done): number {
  const fa = a.hits >= a.goal
  const fb = b.hits >= b.goal
  if (fa !== fb) return fa ? 0 : 1
  if (fa) {
    const l = a.ms * b.goal
    const r = b.ms * a.goal
    if ((l > r ? l - r : r - l) < TIE_MS * a.goal * b.goal) return 2
    return l < r ? 0 : 1
  }
  const l = a.hits * b.goal
  const r = b.hits * a.goal
  return l === r ? 2 : l > r ? 0 : 1
}

type Phase = 'countdown' | 'live' | 'waiting'
/** 每顆球除了物理狀態之外的東西。 */
interface BallMeta {
  /** 持球者的 id。 */
  holder: string | null
  heldSteps: number
  /** 飛行中：誰丟的、他那一隊、出手時是不是站在外場。第一次觸地、撞牆或打中人之後清掉。 */
  flying: { by: string; team: number; outside: boolean } | null
  /** 離上一次被撿或被丟過了幾步。 */
  idle: number
}

export class Dodgeball implements Sport {
  readonly balls: SportBall[] = [0, 1].map((id) => ({ id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, frozen: false, holder: 0xff }))
  private meta: BallMeta[] = [0, 1].map(() => ({ holder: null, heldSteps: 0, flying: null, idle: 0 }))
  /** 第幾輪（1、2）與進攻方（0 龍、1 虎）。 */
  private no = 1
  private attack = 0
  private phase: Phase = 'countdown'
  private countLeft = COUNTDOWN_STEPS
  private hits = 0
  /** 這一輪的目標；還沒開始計時為 0。 */
  private goal = 0
  /** 這一輪已經計時的步數。 */
  private elapsed = 0
  /** 各隊進攻那一輪的結果（索引是進攻方）。 */
  private done: [Done | null, Done | null] = [null, null]
  /** 保護時間與出界計步（玩家 id → 步數）。 */
  private protect = new Map<string, number>()
  private outside = new Map<string, number>()
  /** action() 產生、下一步回報的結果。 */
  private queued: Outcome[] = []

  constructor() {
    this.home()
  }

  /** 開始比賽的條件：兩隊都至少有一人在演武場。不行時回傳原因代碼。 */
  static canStart(players: ReadonlyArray<PlayerView>): string | null {
    return players.some((p) => p.team === 1) && players.some((p) => p.team === 2) ? null : 'need_teams'
  }

  /** 兩顆球回到內場兩端外面的起始位置。 */
  private home(): void {
    for (const b of this.balls) {
      Object.assign(b, { x: b.id === 0 ? DODGEBALL.ballX : -DODGEBALL.ballX, y: DODGEBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0, holder: 0xff })
      Object.assign(this.meta[b.id]!, { holder: null, heldSteps: 0, flying: null, idle: 0 })
    }
  }

  /** 目前這一輪的狀態（主機加上時間後廣播成 round 訊息）。 */
  round(): RoundState {
    const d = this.done
    return {
      no: this.no,
      attack: this.attack,
      phase: this.phase,
      countdownMs: this.phase === 'countdown' ? stepsToMs(this.countLeft) : 0,
      hits: this.hits,
      goal: this.goal,
      elapsedMs: stepsToMs(this.elapsed),
      times: [d[0] ? d[0].ms : null, d[1] ? d[1].ms : null],
      goals: [d[0] ? d[0].goal : null, d[1] ? d[1].goal : null],
    }
  }

  private toPhase(phase: Phase, out: Outcome[]): void {
    this.phase = phase
    if (phase === 'countdown') this.countLeft = COUNTDOWN_STEPS
    out.push({ t: 'round', ...this.round() })
  }

  /** 球離手掉下來，往場外滾。 */
  private drop(i: number): void {
    const b = this.balls[i]!
    const m = this.meta[i]!
    const d = Math.sqrt(b.x * b.x + b.z * b.z)
    m.holder = null
    m.idle = 0
    b.holder = 0xff
    b.vx = d < 1e-9 ? DROP_SPEED : (b.x / d) * DROP_SPEED
    b.vy = 0
    b.vz = d < 1e-9 ? 0 : (b.z / d) * DROP_SPEED
  }

  /** 防守方被命中一次（丟中或出界）；到達目標就結束這一輪。 */
  private hit(out: Outcome[], target: string, reason: string, by?: string): void {
    this.hits++
    this.protect.set(target, PROTECT_STEPS)
    this.outside.delete(target)
    out.push(by === undefined ? { t: 'score', side: this.attack, target, reason } : { t: 'score', side: this.attack, by, target, reason })
    if (this.hits >= this.goal) this.endRound(out)
  }

  private endRound(out: Outcome[]): void {
    this.done[this.attack] = { ms: stepsToMs(this.elapsed), goal: this.goal, hits: this.hits }
    if (this.no === 2) {
      // 帶齊兩輪結果的最後一則 round，再結束比賽
      out.push({ t: 'round', ...this.round() })
      out.push({ t: 'end', winner: winnerOf(this.done[0]!, this.done[1]!) })
      return
    }
    for (const m of this.meta) if (m.holder !== null) out.push({ t: 'hold', id: m.holder, item: 0 })
    this.home()
    this.no = 2
    this.attack = 1 - this.attack
    this.hits = 0
    this.goal = 0
    this.elapsed = 0
    this.protect.clear()
    this.outside.clear()
    this.toPhase('countdown', out)
  }

  step(players: ReadonlyArray<PlayerView>): Outcome[] {
    const out = this.queued
    this.queued = []
    if (this.done[0] && this.done[1]) return out
    const defend = 1 - this.attack
    const ready = players.some((p) => p.team - 1 === this.attack) && players.some((p) => p.team - 1 === defend)
    if (this.phase === 'countdown') {
      if (--this.countLeft === 0) {
        if (ready) {
          let n = 0
          for (const p of players) if (p.team - 1 === defend) n++
          this.goal = n * GOAL_PER_DEFENDER > GOAL_MAX ? GOAL_MAX : n * GOAL_PER_DEFENDER
          this.toPhase('live', out)
        } else this.toPhase('waiting', out)
      }
    } else if (this.phase === 'waiting') {
      // 還沒開始計時過的重新倒數，計時中暫停的直接繼續
      if (ready) this.toPhase(this.goal === 0 ? 'countdown' : 'live', out)
    } else if (!ready) {
      this.toPhase('waiting', out)
    } else if (++this.elapsed >= ROUND_MAX_STEPS) {
      this.endRound(out)
      return out
    }
    for (const [id, left] of this.protect) {
      if (left <= 1) this.protect.delete(id)
      else this.protect.set(id, left - 1)
    }

    const round = this.no
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i]!
      const m = this.meta[i]!
      if (m.holder !== null) {
        const id = m.holder
        const p = players.find((q) => q.id === id)
        if (!p) {
          // 離開演武場或斷線：他的 hold 由主機自己清成 0 並廣播，規則不回報
          this.drop(i)
        } else if (p.team - 1 !== this.attack || ++m.heldSteps >= HOLD_MAX_STEPS) {
          // 換隊了，或拿太久
          this.drop(i)
          out.push({ t: 'hold', id, item: 0 })
        } else {
          Object.assign(b, { x: p.x, y: HOLD_Y, z: p.z, vx: p.vx, vy: 0, vz: p.vz })
        }
        continue
      }
      const ev = stepBall(b, BALL_DT, DODGEBALL_BALL, DODGEBALL_COURT)
      if (++m.idle >= STUCK_STEPS) {
        Object.assign(b, { x: b.id === 0 ? DODGEBALL.ballX : -DODGEBALL.ballX, y: DODGEBALL_BALL.radius, z: 0, vx: 0, vy: 0, vz: 0 })
        m.flying = null
        m.idle = 0
        continue
      }
      const f = m.flying
      if (!f) continue
      const R = DODGEBALL_BALL.radius
      const c = DODGEBALL_COURT.bounds
      // 觸地或撞牆（球心被擋在牆邊）就不再是飛行中
      if (ev.ground || b.y <= R || b.x <= c.minX + R || b.x >= c.maxX - R || b.z <= c.minZ + R || b.z >= c.maxZ - R) {
        m.flying = null
        continue
      }
      if (this.phase !== 'live' || !f.outside || f.team - 1 !== this.attack) continue
      for (const p of players) {
        // 只有站在內場、不在保護時間內的防守方會被打中；其他人球直接穿過去
        if (p.team - 1 !== defend || !inInner(p.x, p.z) || this.protect.has(p.id)) continue
        const dx = b.x - p.x
        const dz = b.z - p.z
        if (Math.sqrt(dx * dx + dz * dz) > BODY_R + R) continue
        const base = p.jumped ? JUMP_LIFT : 0
        if (b.y < base - R || b.y > base + BODY_H + R) continue
        b.vx = -b.vx * HIT_BOUNCE
        b.vy = -b.vy * HIT_BOUNCE + HIT_UP
        b.vz = -b.vz * HIT_BOUNCE
        m.flying = null
        this.hit(out, p.id, 'hit', f.by)
        // 這一下結束了這一輪（球已經回到起始位置，或比賽結束）：這一步到此為止
        if (this.no !== round || (this.done[0] && this.done[1])) return out
        break
      }
    }

    // 不在場上的人不留出界計步（回來後重新數）
    for (const id of this.outside.keys()) if (!players.some((p) => p.id === id)) this.outside.delete(id)
    if (this.phase === 'live') {
      for (const p of players) {
        if (p.team - 1 !== defend) continue
        if (inInner(p.x, p.z) || this.protect.has(p.id)) {
          this.outside.delete(p.id)
          continue
        }
        const n = (this.outside.get(p.id) ?? 0) + 1
        if (n < OUT_STEPS) {
          this.outside.set(p.id, n)
          continue
        }
        this.hit(out, p.id, 'out_of_court')
        // 這一下結束了這一輪：防守方已經換人，不再往下數
        if (this.no !== round || (this.done[0] && this.done[1])) break
      }
    }
    return out
  }

  action(who: PlayerView, action: string, dir: number): string | null {
    if (action !== 'grab' && action !== 'shoot') return 'wrong_sport'
    if (who.team !== 1 && who.team !== 2) return 'no_team'
    if (this.done[0] && this.done[1]) return 'out_of_reach'
    const held = this.meta.findIndex((m) => m.holder === who.id)
    if (action === 'shoot') {
      if (held < 0) return 'no_ball'
      const b = this.balls[held]!
      const m = this.meta[held]!
      const fx = Math.sin(dir)
      const fz = Math.cos(dir)
      m.holder = null
      m.idle = 0
      m.flying = { by: who.id, team: who.team, outside: !inInner(who.x, who.z) }
      Object.assign(b, { x: who.x + fx * RELEASE_AHEAD, y: THROW_Y, z: who.z + fz * RELEASE_AHEAD, vx: fx * THROW_H, vy: THROW_V, vz: fz * THROW_H, holder: 0xff })
      this.queued.push({ t: 'hold', id: who.id, item: 0 })
      return null
    }
    if (who.team - 1 !== this.attack) return 'not_attacking'
    if (held >= 0) return 'out_of_reach'
    // 撿最近的一顆（一樣近取球號小的）
    let best = -1
    let bestD = GRAB_REACH
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i]!
      if (this.meta[i]!.holder !== null || b.y >= GRAB_MAX_Y) continue
      const dx = b.x - who.x
      const dz = b.z - who.z
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d > bestD || (best >= 0 && d === bestD)) continue
      best = i
      bestD = d
    }
    if (best < 0) return 'out_of_reach'
    const m = this.meta[best]!
    m.holder = who.id
    m.heldSteps = 0
    m.flying = null
    m.idle = 0
    Object.assign(this.balls[best]!, { x: who.x, y: HOLD_Y, z: who.z, vx: who.vx, vy: 0, vz: who.vz, holder: who.n })
    this.queued.push({ t: 'hold', id: who.id, item: ITEM_DODGEBALL })
    return null
  }
}
