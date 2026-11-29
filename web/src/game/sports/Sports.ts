// 演武場的比賽：比賽狀態、隊伍、比分提示、球的外插與本機帶球預測，離線模式另外自己當伺服器。
// 由 GameCore 建立（不依賴 Vue、Three.js、DOM；畫球交給注入的 BallMesh），連線與離線走同一套處理函式。
// 設計見 docs/superpowers/specs/2026-11-29-arena-sports-00-foundation-design.md 與 …-01-football-design.md。
import { t, type MessageKey } from '../../i18n'
import type { UiState } from '../GameCore'
import { decodeBalls, type BallWireState } from '../net/binaryFrame'
import { ARENA_LAYOUTS } from '../world/arena'
import type { Ball, Court } from '../world/ball'
import { FOOTBALL_COURT } from '../world/courts'
import { dribble } from '../world/sports/football'
import { Match, SPORTS, type MatchMsg, type ScoreMsg } from '../world/sports/match'
import type { PlayerView } from '../world/sports/types'
import type { ZoneId } from '../world/zones'
import { BallView } from './ballView'

/** 運動 key → 球場碰撞形狀（match.ts 的 SPORTS 沒有這一欄，在這裡查）。 */
const COURTS: Record<string, Court> = { football: FOOTBALL_COURT }
/** 運動 key → 桌機 F 鍵的主要動作。 */
const PRIMARY_ACTION: Record<string, string> = { football: 'kick' }
/** 會預測本機帶球的運動。 */
const DRIBBLE_SPORTS = new Set(['football'])
/** 分出勝負的結果橫幅顯示多久（毫秒）。 */
export const RESULT_MS = 8000
/** welcome 之後補送的 match 在這段時間內到達就不提示（毫秒，同 GameCore 的 arenaQuietUntil）。 */
const QUIET_MS = 1000
/** 本機一幀位移推出的速度超過這個值（m/s）視為瞬移（校正、切換場景），不算速度。 */
const MAX_LOCAL_SPEED = 8

export interface SportsHost {
  /** 有伺服器（net.enabled）；false 是離線模式，Sports 自己當伺服器。 */
  online: boolean
  now(): number
  /** 自己的 id（離線或還沒 welcome 時是 'local'）。 */
  selfId(): string
  /** 伺服器時間 − performance.now()（離線為 0）。 */
  serverOffset(): number
  /** 演武場目前的佈置。 */
  arenaLayout(): number
  toast(text: string): void
  play(name: string): void
  /** 換隊服（id 為 null 是本機玩家）。 */
  setTeamLook(id: string | null, team: number): void
  /** 玩家目前的名字；找不到為 null。 */
  nameOf(id: string): string | null
  balls: { update(kind: string | null, balls: ReadonlyArray<{ x: number; y: number; z: number }>, dt: number): void }
  /** 低頻摘要變了：重推 UiState 並重繪。 */
  changed(): void
}

type MatchUi = NonNullable<UiState['match']>

const teamOf = (n: number): number => (n === 1 || n === 2 ? n : 0)
const sideName = (side: number): string | null => (side === 0 ? t('team.dragon') : side === 1 ? t('team.tiger') : null)

export class Sports {
  on = false
  /** 比賽的佈置（on 時有效）。 */
  layout = 0
  score: [number, number] = [0, 0]
  /** 時間到的伺服器時間（毫秒）；沒有時間限制為 0。 */
  endsAt = 0
  result: { winner: number; score: [number, number]; until: number } | null = null
  myTeam = 0
  /** 遠端玩家的隊伍（只記 1、2）。 */
  readonly teams = new Map<string, number>()
  private zone: ZoneId = 'courtyard'
  private quietUntil = 0
  private readonly view = new BallView()
  /** 離線模式的比賽主機。 */
  private readonly host = new Match()
  /** 本機上一幀的位置與推得的速度（帶球預測、離線主機的 PlayerView 用）。 */
  private local = { x: 0, z: 0, vx: 0, vz: 0, riding: false, valid: false }
  private readonly predict = (b: Ball): void => {
    dribble(b, this.local, SPORTS[this.layout]!.params.radius)
  }

  constructor(private readonly h: SportsHost) {}

  /** 目前比賽的運動 key；沒在比賽為 null。 */
  get sportKey(): string | null {
    return this.on ? SPORTS[this.layout]!.key : null
  }

  /** 比賽進行中而且人在演武場（GameCore 據此不降到閒置幀率）。 */
  get active(): boolean {
    return this.on && this.zone === 'arena'
  }

  /** 桌機 F 鍵的動作：人在演武場、有比賽時才有。 */
  primaryAction(): string | null {
    const key = this.zone === 'arena' ? this.sportKey : null
    return key ? (PRIMARY_ACTION[key] ?? null) : null
  }

  /** welcome：比賽狀態歸零、隊伍清空（之後由快照重建）；比賽中伺服器會補送 match，補送不提示。 */
  reset(): void {
    this.on = false
    this.layout = 0
    this.score = [0, 0]
    this.endsAt = 0
    this.result = null
    this.myTeam = 0
    this.teams.clear()
    this.view.clear()
    this.quietUntil = this.h.now() + QUIET_MS
  }

  /** welcome／join 快照裡的隊伍。遠端玩家的隊服由 Players.upsert 換，這裡只記對照；自己的隊服在這裡換。 */
  snapshotTeam(id: string, team: number): void {
    const tm = teamOf(team)
    if (id === this.h.selfId()) {
      this.myTeam = tm
      this.h.setTeamLook(null, tm)
    } else if (tm) this.teams.set(id, tm)
    else this.teams.delete(id)
  }

  remove(id: string): void {
    this.teams.delete(id)
  }

  /** 本機換了場景：離開演武場時自己先清成觀戰（伺服器隨後廣播確認，不提示），球等回來後的下一幀再顯示。 */
  setZone(zone: ZoneId): void {
    if (zone === this.zone) return
    if (this.zone === 'arena' && this.myTeam !== 0) {
      this.myTeam = 0
      this.h.setTeamLook(null, 0)
    }
    this.zone = zone
    this.view.clear()
    this.local.valid = false
    this.h.changed()
  }

  onMatch(m: MatchMsg): void {
    const now = this.h.now()
    const inArena = this.zone === 'arena'
    const loud = inArena && now > this.quietUntil
    const was = this.on
    // 下行寬鬆：不認得的佈置當作沒在比賽
    const on = m.on && SPORTS[m.layout] != null
    this.on = on
    this.layout = on ? m.layout : 0
    this.score = [m.score[0], m.score[1]]
    this.endsAt = on ? (m.endsAt ?? 0) : 0
    if (on !== was || !on) this.view.clear()
    if (on && !was) {
      this.result = null
      if (loud) this.h.toast(t('match.started', { name: t(ARENA_LAYOUTS[m.layout]!.label) }))
    } else if (!on) {
      // 分出勝負的結果由 UiState.match.result 顯示橫幅，不另外提示
      if (m.winner !== undefined && m.winner >= 0 && m.winner <= 2) {
        if (inArena) this.result = { winner: m.winner, score: [m.score[0], m.score[1]], until: now + RESULT_MS }
      } else if (was && loud) this.h.toast(t('match.stopped'))
    }
    this.h.changed()
  }

  onScore(m: ScoreMsg): void {
    this.score = [m.score[0], m.score[1]]
    if (this.zone === 'arena') {
      this.h.play('drum')
      const text = this.scoreText(m)
      if (text) this.h.toast(text)
    }
    this.h.changed()
  }

  private scoreText(m: ScoreMsg): string | null {
    const side = sideName(m.side)
    if (!side) return null
    if (m.reason === 'own_goal') return t('score.ownGoal', { side })
    if (m.reason !== 'goal') return null
    const name = m.by ? this.h.nameOf(m.by) : null
    return name ? t('score.goal', { side, name }) : t('score.goalNoName', { side })
  }

  onTeam(m: { id: string; team: number }): void {
    const tm = teamOf(m.team)
    if (m.id === this.h.selfId()) {
      const was = this.myTeam
      this.myTeam = tm
      this.h.setTeamLook(null, tm)
      // 人不在演武場（例如離開時被伺服器清掉）不提示
      if (was !== tm && this.zone === 'arena') {
        this.h.toast(tm ? t('team.joined', { side: t(tm === 1 ? 'team.dragon' : 'team.tiger') }) : t('team.left'))
      }
    } else {
      if (tm) this.teams.set(m.id, tm)
      else this.teams.delete(m.id)
      this.h.setTeamLook(m.id, tm)
    }
    this.h.changed()
  }

  /** 球的幀：at 是伺服器時間（毫秒）。人不在演武場、沒在比賽時忽略。 */
  onBalls(m: { at: number; balls: readonly BallWireState[] }): void {
    const key = this.sportKey
    if (!key || this.zone !== 'arena') return
    this.view.onFrame(m.at, m.balls, this.h.now() + this.h.serverOffset(), SPORTS[this.layout]!.params, COURTS[key]!, this.pusher(key))
  }

  /** 本機帶球預測：有隊伍、沒在開車、這個運動會帶球時才推。遠端玩家不預測。 */
  private pusher(key: string): ((b: Ball) => void) | undefined {
    return this.myTeam !== 0 && !this.local.riding && this.local.valid && DRIBBLE_SPORTS.has(key) ? this.predict : undefined
  }

  /** 每個渲染幀：記下本機位置與速度、推進離線主機、外插並畫球。 */
  update(now: number, dt: number, x: number, z: number, riding: boolean): void {
    const l = this.local
    let vx = 0
    let vz = 0
    if (l.valid && dt > 0) {
      vx = (x - l.x) / dt
      vz = (z - l.z) / dt
      if (Math.hypot(vx, vz) > MAX_LOCAL_SPEED) vx = vz = 0
    }
    Object.assign(l, { x, z, vx, vz, riding, valid: true })
    const inArena = this.zone === 'arena'

    if (!this.h.online) {
      const { msgs, sendBalls } = this.host.tick(now, inArena && !riding ? [this.selfView()] : [], inArena ? 1 : 0)
      for (const msg of msgs) {
        if (msg.t === 'match') this.onMatch(msg)
        else this.onScore(msg)
      }
      const frame = sendBalls && inArena ? this.host.frame(now) : null
      const decoded = frame && decodeBalls(frame)
      // 離線時的時基就是 performance.now()（serverOffset 為 0）
      if (decoded) this.onBalls({ at: now, balls: decoded.balls })
    }

    if (this.result && now >= this.result.until) this.result = null

    const key = this.sportKey
    if (key && inArena && this.view.balls.length > 0) {
      this.h.balls.update(key, this.view.step(dt, SPORTS[this.layout]!.params, COURTS[key]!, this.pusher(key)), dt)
    } else {
      this.h.balls.update(null, [], dt)
    }
  }

  ui(inArena: boolean): UiState['match'] {
    if (!inArena) return null
    const layout = this.on ? this.layout : this.h.arenaLayout()
    const def = SPORTS[layout]
    const label: MessageKey = ARENA_LAYOUTS[layout]?.label ?? 'arena.layout.empty'
    const res = this.result
    const out: MatchUi = {
      on: this.on,
      canStart: def != null,
      sport: t(label),
      score: [this.score[0], this.score[1]],
      target: def ? def.target : null,
      secsLeft: this.on && this.endsAt ? Math.max(0, Math.ceil((this.endsAt - (this.h.now() + this.h.serverOffset())) / 1000)) : null,
      myTeam: this.myTeam,
      result: res ? { winner: res.winner, score: [res.score[0], res.score[1]] } : null,
    }
    return out
  }

  /** UiState.match 的內容指紋（秒數、比分、結果變了就變），GameCore 據此決定要不要重推。 */
  uiKey(inArena: boolean): string {
    return JSON.stringify(this.ui(inArena))
  }

  // ---------- 離線模式：自己當伺服器 ----------

  private selfView(): PlayerView {
    const l = this.local
    return { id: this.h.selfId(), n: 0, x: l.x, z: l.z, vx: l.vx, vz: l.vz, team: this.myTeam }
  }

  /** 開始／結束比賽（只限人在演武場）。 */
  offlineToggle(): void {
    if (this.zone !== 'arena') return
    const msg = this.host.on ? this.host.stop() : this.host.start(this.h.arenaLayout(), this.h.now())
    if (msg) this.onMatch(msg)
  }

  /** 結束比賽（離線切換佈置前）。 */
  offlineStop(): void {
    const msg = this.host.stop()
    if (msg) this.onMatch(msg)
  }

  /** 選隊（只限人在演武場、0～2、與目前不同）。 */
  offlineTeam(team: number): void {
    if (this.zone !== 'arena' || !Number.isInteger(team) || team < 0 || team > 2 || team === this.myTeam) return
    this.onTeam({ id: this.h.selfId(), team })
  }

  /** 運動動作：接受回傳 null，拒絕回傳原因代碼（同連線時 ack 的 reason）。 */
  offlineAction(id: string, dir: number): string | null {
    return this.host.action(this.selfView(), id, dir)
  }
}
