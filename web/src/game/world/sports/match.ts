// 比賽主機：開關、比分、時間限制、補步，與球的幀。mock 伺服器與離線模式共用這一份；
// Rust 伺服器的房間（server/src/room.rs + server/src/sports/）行為相同。回傳的訊息就是要廣播的下行 JSON。
import { BALL_DT, ballAtRest } from '../ball.ts'
import { encodeBalls } from '../../net/binaryFrame.ts'
import { Badminton, SHUTTLE } from './badminton.ts'
import { BASKETBALL_BALL, Basketball } from './basketball.ts'
import { FOOTBALL_BALL, Football } from './football.ts'
import type { PlayerView, Sport } from './types.ts'
import { VOLLEYBALL_BALL, Volleyball } from './volleyball.ts'

/** 佈置編號 → 運動（索引同 world/arena.ts 的 ARENA_LAYOUTS）。null 是還沒有規則的佈置，不能開始比賽。 */
export const SPORTS: ReadonlyArray<{ key: string; target: number; durationMs: number; create(): Sport; params: typeof FOOTBALL_BALL } | null> = [
  null,
  { key: 'football', target: 5, durationMs: 5 * 60_000, create: () => new Football(), params: FOOTBALL_BALL },
  { key: 'badminton', target: 21, durationMs: 10 * 60_000, create: () => new Badminton(), params: SHUTTLE },
  { key: 'basketball', target: 30, durationMs: 10 * 60_000, create: () => new Basketball(), params: BASKETBALL_BALL },
  { key: 'volleyball', target: 25, durationMs: 10 * 60_000, create: () => new Volleyball(), params: VOLLEYBALL_BALL },
]
/** 運動動作：走比賽規則而不是一般動作的轉送，另有自己的限速（每秒 4 則、突發 4 則）。 */
export const SPORT_ACTIONS: ReadonlyArray<string> = ['kick', 'hit', 'shoot', 'grab']
/** 演武場連續這麼久沒有在線玩家就結束比賽。 */
export const EMPTY_STOP_MS = 120_000
const STEP_MS = BALL_DT * 1000
/** 一次最多補幾步，再多就丟掉時間。 */
const MAX_CATCH_UP = 6

export type MatchMsg = { t: 'match'; on: boolean; layout: number; score: [number, number]; endsAt?: number; winner?: number }
/** 某位玩家手上的東西變了（規則回報；主機要記到玩家身上，進快照）。 */
export type HoldMsg = { t: 'hold'; id: string; item: number }
export type ScoreMsg = { t: 'score'; score: [number, number]; side: number; by?: string; target?: string; reason: string }

export class Match {
  on = false
  layout = 0
  score: [number, number] = [0, 0]
  /** 時間到的時刻（now 的同一個時基，毫秒）；沒有時間限制為 0。 */
  endsAt = 0
  private sport: Sport | null = null
  private simAt = 0
  private emptySince = 0
  private steps = 0

  /** 目前狀態的 match 訊息（on 時 welcome 之後補送這一則）。 */
  message(winner?: number): MatchMsg {
    return {
      t: 'match',
      on: this.on,
      layout: this.layout,
      score: [this.score[0], this.score[1]],
      ...(this.on && this.endsAt ? { endsAt: this.endsAt } : {}),
      ...(winner === undefined ? {} : { winner }),
    }
  }

  /** 開始比賽：佈置沒有規則或已經在比賽中回傳 null。 */
  start(layout: number, now: number): MatchMsg | null {
    const def = SPORTS[layout]
    if (this.on || !def) return null
    this.on = true
    this.layout = layout
    this.score = [0, 0]
    this.endsAt = def.durationMs ? now + def.durationMs : 0
    this.sport = def.create()
    this.simAt = this.emptySince = now
    this.steps = 0
    return this.message()
  }

  /** 結束比賽（按鈕、切換佈置、沒人、分出勝負）：沒在比賽回傳 null。 */
  stop(winner?: number): MatchMsg | null {
    if (!this.on) return null
    this.on = false
    this.sport = null
    return this.message(winner)
  }

  /**
   * 推進到 now。players 是規則看得到的玩家（依 n 排序），arenaOnline 是演武場的在線人數。
   * 回傳要廣播給全房的訊息，以及這次要不要送球的幀（動的時候 30 Hz、靜止或凍結 2 Hz）。
   */
  tick(now: number, players: ReadonlyArray<PlayerView>, arenaOnline: number): { msgs: Array<MatchMsg | ScoreMsg | HoldMsg>; sendBalls: boolean } {
    const msgs: Array<MatchMsg | ScoreMsg | HoldMsg> = []
    if (!this.on || !this.sport) return { msgs, sendBalls: false }
    if (arenaOnline > 0) this.emptySince = now
    else if (now - this.emptySince >= EMPTY_STOP_MS) return { msgs: [this.stop()!], sendBalls: false }
    const def = SPORTS[this.layout]!
    let due = Math.floor((now - this.simAt) / STEP_MS)
    if (due > MAX_CATCH_UP) {
      due = MAX_CATCH_UP
      this.simAt = now - due * STEP_MS
    }
    let sendBalls = false
    for (let i = 0; i < due; i++) {
      this.simAt += STEP_MS
      this.steps++
      for (const o of this.sport.step(players)) {
        if (o.t === 'hold') {
          msgs.push(o)
          continue
        }
        const total = this.score[o.side]! + (o.points ?? 1)
        this.score[o.side] = total > 255 ? 255 : total
        msgs.push({ t: 'score', score: [this.score[0], this.score[1]], side: o.side, ...(o.by ? { by: o.by } : {}), ...(o.target ? { target: o.target } : {}), reason: o.reason })
        if (this.score[o.side]! >= def.target) {
          msgs.push(this.stop(o.side)!)
          return { msgs, sendBalls: false }
        }
      }
      const quiet = this.sport.balls.every((b) => b.frozen || b.holder !== 0xff || ballAtRest(b, def.params))
      // 第一步就送一則：開賽後不必等半秒才看得到球
      if (this.steps === 1 || this.steps % (quiet ? 30 : 2) === 0) sendBalls = true
    }
    if (this.endsAt && now >= this.endsAt) {
      const [a, b] = this.score
      msgs.push(this.stop(a > b ? 0 : b > a ? 1 : 2)!)
      return { msgs, sendBalls: false }
    }
    return { msgs, sendBalls }
  }

  /** 運動動作：接受回傳 null，拒絕回傳原因代碼（ack 的 reason）。 */
  action(who: PlayerView, action: string, dir: number): string | null {
    if (!this.on || !this.sport) return 'no_match'
    return this.sport.action(who, action, dir)
  }

  /** 球的二進位幀；serverNow 是伺服器 Unix 毫秒。沒在比賽回傳 null。 */
  frame(serverNow: number): Uint8Array | null {
    return this.sport ? encodeBalls(serverNow, this.sport.balls) : null
  }
}
