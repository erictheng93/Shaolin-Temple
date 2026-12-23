// 演武場的比賽：比賽狀態、隊伍、比分提示、球的外插與本機帶球預測，離線模式另外自己當伺服器。
// 由 GameCore 建立（不依賴 Vue、Three.js、DOM；畫球交給注入的 BallMesh），連線與離線走同一套處理函式。
// 設計見 docs/superpowers/specs/2026-11-29-arena-sports-00-foundation-design.md 與 …-01-football-design.md、…-02-volleyball-design.md、…-03-badminton-design.md、…-04-basketball-design.md、…-05-dodgeball-design.md。
import { t, type MessageKey } from '../../i18n'
import type { UiState } from '../GameCore'
import { decodeBalls, type BallWireState } from '../net/binaryFrame'
import { ARENA_LAYOUTS } from '../world/arena'
import { BALL_DT, type Ball, type Court, type StepEvents } from '../world/ball'
import { BADMINTON, BADMINTON_COURT, BASKETBALL_COURT, DODGEBALL_COURT, FOOTBALL_COURT, VOLLEYBALL_COURT } from '../world/courts'
import { HIT_REACH, ITEM_RACKET, RACK_REACH } from '../world/sports/badminton'
import { GRAB_MAX_Y, GRAB_REACH, HOLD_MAX_STEPS, ITEM_BASKETBALL, STEAL_REACH } from '../world/sports/basketball'
import * as dodge from '../world/sports/dodgeball'
import { dribble, KICKOFF_MS } from '../world/sports/football'
import { Match, SPORTS, type HoldMsg, type MatchMsg, type RoundMsg, type ScoreMsg } from '../world/sports/match'
import type { PlayerView } from '../world/sports/types'
import type { ZoneId } from '../world/zones'
import { BallView } from './ballView'
import type { RoundUi } from './roundUi'

/** 運動 key → 球場碰撞形狀（match.ts 的 SPORTS 沒有這一欄，在這裡查）。 */
const COURTS: Record<string, Court> = { football: FOOTBALL_COURT, badminton: BADMINTON_COURT, volleyball: VOLLEYBALL_COURT, basketball: BASKETBALL_COURT, dodgeball: DODGEBALL_COURT }
/** 運動 key → 桌機 F 鍵的主要動作。 */
const PRIMARY_ACTION: Record<string, string> = { football: 'kick', badminton: 'hit', volleyball: 'hit', basketball: 'shoot', dodgeball: 'shoot' }
/** 運動 key → 桌機 E 鍵的次要動作（拿／放器材、撿球與抄球）。 */
const SECONDARY_ACTION: Record<string, string> = { badminton: 'grab', basketball: 'grab', dodgeball: 'grab' }
/** 主要動作要先拿在手上的東西（hold 的編號）。 */
const NEEDS_ITEM: Record<string, number> = { badminton: ITEM_RACKET, basketball: ITEM_BASKETBALL, dodgeball: dodge.ITEM_DODGEBALL }
/** 持球超過這麼久（毫秒）球自動掉落（籃球、躲避球）；剩 DROP_WARN_MS 起每秒提示一次。 */
const HOLD_MAX_MS = HOLD_MAX_STEPS * BALL_DT * 1000
const DODGE_HOLD_MAX_MS = dodge.HOLD_MAX_STEPS * BALL_DT * 1000
/** 躲避球持球時球抱在胸前：前方這麼遠（公尺），高度 dodge.HOLD_Y。 */
const DODGE_HOLD_AHEAD = 0.35
const DROP_WARN_MS = 3000
/** 運球（純外觀）：球在持球者右前方，以 |sin| 曲線在地面與手之間彈，週期 DRIBBLE_S 秒，每次觸地一聲。 */
const DRIBBLE_S = 0.5
const DRIBBLE_AHEAD = 0.35
const DRIBBLE_SIDE = 0.2
const DRIBBLE_HAND_Y = 0.7
/** 運球聲聽得到的距離（公尺）；更遠的持球者不播。 */
const DRIBBLE_RANGE = 14
/** 撿起、離手時球從原本畫的位置滑過去的時間常數（秒）；相差超過 HANDOFF_SNAP（公尺）直接跳。 */
const HANDOFF_TAU = 0.06
const HANDOFF_SNAP = 3
/** 打框、打板聲的最短間隔（毫秒）：在框上彈跳時不要連發。 */
const CLANG_GAP_MS = 150
/** 自己的球沒了之後這麼久（毫秒）內對方拿到球，算被抄走。 */
const STEAL_WINDOW_MS = 300
/** 球場上聲音聽得到的距離（公尺），同 GameCore 的 SFX_HEARING_RANGE。 */
const HEARING_RANGE = 28
/** 離線主機判斷「剛跳過」的時間窗（毫秒），同 gameplay/modules/jump.ts 的 JUMP_MS（Sports.test.ts 檢查）。 */
export const JUMP_WINDOW_MS = 650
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
  /** 播音效；gain 省略為 1。 */
  play(name: string, gain?: number): void
  /** 玩家目前畫面上的位置與面向（id 為 null 是本機玩家）；不在同一個場景或找不到為 null。 */
  poseOf(id: string | null): { x: number; z: number; heading: number } | null
  /** 換隊服（id 為 null 是本機玩家）。 */
  setTeamLook(id: string | null, team: number): void
  /** 玩家目前的名字；找不到為 null。 */
  nameOf(id: string): string | null
  /** 換手上拿的東西的外觀（id 為 null 是本機玩家）。 */
  setHold(id: string | null, item: number): void
  balls: { update(kind: string | null, balls: ReadonlyArray<{ x: number; y: number; z: number }>, dt: number): void }
  /** 場邊器材（render/SportsProps）：kind 是要顯示器材的運動，racketsLeft 是架上的球拍數。 */
  props: { update(kind: string | null, racketsLeft: number): void }
  /** 躲避球被打中（或判出界）的人播暈眩片段（id 為 null 是本機玩家）：純外觀、不鎖定移動、不送伺服器。 */
  dizzy(id: string | null): void
  /** 低頻摘要變了：重推 UiState 並重繪。 */
  changed(): void
}

type MatchUi = NonNullable<UiState['match']>

const teamOf = (n: number): number => (n === 1 || n === 2 ? n : 0)
const itemOf = (n: number): number => (n === ITEM_RACKET || n === ITEM_BASKETBALL || n === dodge.ITEM_DODGEBALL ? n : 0)
const sideName = (side: number): string | null => (side === 0 ? t('team.dragon') : side === 1 ? t('team.tiger') : null)

export class Sports {
  on = false
  /** 比賽的佈置（on 時有效）。 */
  layout = 0
  score: [number, number] = [0, 0]
  /** 時間到的伺服器時間（毫秒）；沒有時間限制為 0。 */
  endsAt = 0
  result: { winner: number; score: [number, number]; until: number; round: RoundMsg | null } | null = null
  /** 躲避球最近一則 round（比賽中；結束時搬進 result 給結果橫幅）。 */
  round: RoundMsg | null = null
  /** 已經提示過「你們進攻／防守」的輪次。 */
  private cuedRound = 0
  /** 已經看過的「自己的隊伍:發球方」（羽球），變了而且輪到自己這隊才提示。 */
  private cuedServe = ''
  myTeam = 0
  /** 遠端玩家的隊伍（只記 1、2）。 */
  readonly teams = new Map<string, number>()
  /** 自己手上拿的東西（0 沒有、1 羽球拍、2 籃球、3 躲避球）。 */
  myHold = 0
  /** 遠端玩家手上的東西（只記非 0）。 */
  readonly holds = new Map<string, number>()
  /** 本機最近一次 jump 動作的時間（performance.now()；離線主機的 PlayerView.jumped 用）。 */
  jumpedAt = -Infinity
  private zone: ZoneId = 'courtyard'
  private quietUntil = 0
  private readonly view = new BallView()
  /** 離線模式的比賽主機。 */
  private readonly host = new Match()
  /** 本機上一幀的位置與推得的速度（帶球預測、離線主機的 PlayerView 用）。 */
  private local = { x: 0, z: 0, vx: 0, vz: 0, riding: false, valid: false }
  private readonly predict = (b: Ball): void => {
    const def = SPORTS[this.layout]!
    // 開球階段（開賽 KICKOFF_MS 內、球還在中圈沒人碰過）伺服器只讓龍隊碰球（Football.canTouch），虎隊不預測
    if (this.myTeam === 2 && b.x === 0 && b.z === 0 && this.h.now() + this.h.serverOffset() < this.endsAt - def.durationMs + KICKOFF_MS) return
    dribble(b, this.local, def.params.radius)
  }
  /** 籃球：自己開始持球的時間、已經提示到剩幾秒、球沒了的時間（判斷被抄）。 */
  private holdSince = 0
  private warnedSecs = 0
  private lostAt = -Infinity
  /** 上一幀畫的球（籃球的撿起、離手要從這裡接）與它是不是在手上；ox… 是還沒滑完的位移。 */
  private drawn = { x: 0, y: 0, z: 0, ox: 0, oy: 0, oz: 0, held: false, valid: false }
  private readonly drawnOut = [{ x: 0, y: 0, z: 0 }]
  /** 躲避球：這一幀畫的球，以及其中沒人持有的那幾顆（nearBall 用）。 */
  private readonly dodgeOut: Array<{ x: number; y: number; z: number }> = []
  private dodgeFree: Array<{ x: number; y: number; z: number }> = []
  private dribbleBeat = 0
  private rimAt = -Infinity
  private boardAt = -Infinity
  private lastRim = false
  private lastBoard = false
  /** 籃球的外插事件：打框、打板（剛碰上的那一步，依距離衰減、限速）。 */
  private readonly listen = (ev: StepEvents, b: Ball): void => {
    const now = this.h.now()
    const gain = Math.max(0, 1 - Math.hypot(b.x - this.local.x, b.z - this.local.z) / HEARING_RANGE)
    if (ev.rim && !this.lastRim && now - this.rimAt >= CLANG_GAP_MS) {
      this.rimAt = now
      this.h.play('rim', gain)
    }
    if (ev.board && !this.lastBoard && now - this.boardAt >= CLANG_GAP_MS) {
      this.boardAt = now
      this.h.play('board', gain)
    }
    this.lastRim = !!ev.rim
    this.lastBoard = !!ev.board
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

  /** 桌機 E 鍵的動作：人在演武場、有比賽、這個運動有器材時才有（羽球是 grab）。 */
  secondaryAction(): string | null {
    const key = this.zone === 'arena' ? this.sportKey : null
    return key ? (SECONDARY_ACTION[key] ?? null) : null
  }

  /**
   * 按主要動作前的提示（動作的 shown 為 false、按了不會執行的情況）：要先拿在手上的運動（羽球、籃球）手上沒有時，
   * 觀戰提示選隊、有隊伍提示先拿球拍或先撿球；排球觀戰提示選隊；可以按為 null。
   */
  primaryHint(): MessageKey | null {
    const key = this.zone === 'arena' ? this.sportKey : null
    if (key === 'volleyball') return this.myTeam === 0 ? 'team.none' : null
    if (key === 'dodgeball' && this.myTeam !== 0 && !this.attacking()) return 'dodge.notAttacking'
    const need = key ? NEEDS_ITEM[key] : undefined
    if (need === undefined) return null
    if (this.myHold === need) {
      const b = this.view.balls[0]
      const far = key === 'badminton' && this.serving() === this.myTeam - 1 && this.local.valid && Math.hypot(b!.sim.x - this.local.x, b!.sim.z - this.local.z) > HIT_REACH
      return far ? 'serve.walkUp' : null
    }
    return this.myTeam === 0 ? 'team.none' : key === 'badminton' ? 'hold.noRacket' : 'hold.noBall'
  }

  /** 羽球等待發球時的發球方（0 龍、1 虎），其他時候為 null。協定不帶：懸著的球在哪一邊就是哪一隊發。 */
  private serving(): number | null {
    const b = this.sportKey === 'badminton' ? this.view.balls[0] : undefined
    return b?.still ? (b.sim.x > 0 ? 0 : 1) : null
  }

  /** 按次要動作前的提示（躲避球：觀戰提示選隊、防守方提示不能拿球）；其他運動與可以按時為 null。 */
  secondaryHint(): MessageKey | null {
    if (this.zone !== 'arena' || this.sportKey !== 'dodgeball') return null
    return this.myTeam === 0 ? 'team.none' : this.attacking() ? null : 'dodge.notAttacking'
  }

  /** 躲避球：自己在這一輪的進攻方（還沒收到 round 時是第 1 輪，龍隊先攻）。 */
  private attacking(): boolean {
    return this.myTeam !== 0 && this.myTeam - 1 === (this.round?.attack ?? 0)
  }

  /** 籃球的持球者：本機為 null、遠端為 id，沒人持有為 undefined（以 hold 為準）。 */
  private holder(): string | null | undefined {
    if (this.myHold === ITEM_BASKETBALL) return null
    for (const [id, h] of this.holds) if (h === ITEM_BASKETBALL) return id
    return undefined
  }

  /**
   * 籃球比賽中本機可以撿球或抄球的距離內（畫面上的球離 GRAB_REACH 內而且夠低，或對方的持球者離 STEAL_REACH 內）。只看距離。
   * 躲避球比賽中：自己在進攻方、手上沒球，而且畫面上任一顆沒人持有的球在撿得到的距離與高度內。
   */
  nearBall(): boolean {
    if (this.zone !== 'arena' || !this.local.valid) return false
    if (this.sportKey === 'dodgeball') {
      const l = this.local
      return this.attacking() && this.myHold !== dodge.ITEM_DODGEBALL && this.dodgeFree.some((b) => b.y < dodge.GRAB_MAX_Y && Math.hypot(b.x - l.x, b.z - l.z) <= dodge.GRAB_REACH)
    }
    if (this.sportKey !== 'basketball') return false
    const id = this.holder()
    if (id === null) return false
    const l = this.local
    if (id === undefined) {
      const d = this.drawn
      return d.valid && d.y < GRAB_MAX_Y && Math.hypot(d.x - l.x, d.z - l.z) <= GRAB_REACH
    }
    const p = this.h.poseOf(id)
    return !!p && this.teams.get(id) !== this.myTeam && Math.hypot(p.x - l.x, p.z - l.z) <= STEAL_REACH
  }

  /** 離任一球拍架 RACK_REACH 內（只看距離，不看有沒有比賽）。 */
  nearRack(x: number, z: number): boolean {
    return BADMINTON.racks.some((r) => Math.hypot(x - r.x, z - r.z) <= RACK_REACH)
  }

  /** 還在架上的球拍數。 */
  get racketsLeft(): number {
    let n = this.myHold === ITEM_RACKET ? 1 : 0
    for (const h of this.holds.values()) if (h === ITEM_RACKET) n++
    return Math.max(0, BADMINTON.rackets - n)
  }

  /** welcome：比賽狀態歸零、隊伍清空（之後由快照重建）；比賽中伺服器會補送 match，補送不提示。 */
  reset(): void {
    this.on = false
    this.layout = 0
    this.score = [0, 0]
    this.endsAt = 0
    this.result = null
    this.round = null
    this.cuedRound = 0
    this.myTeam = 0
    this.teams.clear()
    this.myHold = 0
    this.holds.clear()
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

  /** welcome／join 快照裡手上的東西。遠端玩家的外觀由 Players.upsert 換，這裡只記對照；自己的外觀在這裡換。 */
  snapshotHold(id: string, item: number): void {
    const h = itemOf(item)
    if (id === this.h.selfId()) {
      this.myHold = h
      this.h.setHold(null, h)
      if (h === ITEM_BASKETBALL || h === dodge.ITEM_DODGEBALL) this.startHolding()
    } else if (h) this.holds.set(id, h)
    else this.holds.delete(id)
  }

  private startHolding(): void {
    this.holdSince = this.h.now()
    this.warnedSecs = 0
  }

  remove(id: string): void {
    this.teams.delete(id)
    this.holds.delete(id)
  }

  /** 清掉 hold：all 為 false 只清自己（離開演武場：別人的 hold 照舊，伺服器只清我的）。不提示。 */
  private clearHolds(all: boolean): void {
    if (this.myHold !== 0) {
      this.myHold = 0
      this.h.setHold(null, 0)
    }
    if (!all) return
    for (const id of this.holds.keys()) this.h.setHold(id, 0)
    this.holds.clear()
  }

  /** 本機換了場景：離開演武場時自己先清成觀戰（伺服器隨後廣播確認，不提示），球等回來後的下一幀再顯示。 */
  setZone(zone: ZoneId): void {
    if (zone === this.zone) return
    if (this.zone === 'arena') {
      if (this.myTeam !== 0) {
        this.myTeam = 0
        this.h.setTeamLook(null, 0)
      }
      this.clearHolds(false)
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
    // 比賽結束：伺服器會把所有人的 hold 逐一清成 0 並廣播；先在本機清掉（離線沒有伺服器，一定要自己清）
    if (!on) this.clearHolds(true)
    if (on && !was) {
      this.result = null
      this.round = null
      this.cuedRound = 0
      this.cuedServe = ''
      if (loud) this.h.toast(t('match.started', { name: t(ARENA_LAYOUTS[m.layout]!.label) }))
    } else if (!on) {
      // 分出勝負的結果由 UiState.match.result 顯示橫幅，不另外提示；躲避球的橫幅取最後一則 round 的時間與目標
      if (m.winner !== undefined && m.winner >= 0 && m.winner <= 2) {
        if (inArena) this.result = { winner: m.winner, score: [m.score[0], m.score[1]], until: now + RESULT_MS, round: this.round }
        if (inArena && this.round) this.h.play('daqing')
      } else if (was && loud) this.h.toast(t('match.stopped'))
      this.round = null
    }
    this.h.changed()
  }

  onScore(m: ScoreMsg): void {
    this.score = [m.score[0], m.score[1]]
    // 躲避球的 round 只在狀態改變時送：這一輪的命中數跟著比分（score[attack] 就是 hits）
    if (this.round) this.round.hits = m.score[this.round.attack]!
    if (this.zone === 'arena' && (m.reason === 'hit' || m.reason === 'out_of_court')) {
      this.onHit(m)
    } else if (this.zone === 'arena') {
      this.h.play('drum')
      if (m.reason === 'basket2' || m.reason === 'basket3') this.h.play('swish')
      const text = this.scoreText(m)
      if (text) this.h.toast(text)
    }
    this.h.changed()
  }

  /**
   * 躲避球的命中（丟中或出界）：被打中的人暈一下、一聲「噗」（依距離衰減）。一輪最多 30 次，所以只有自己丟中或被打中時才提示，
   * 其他人的命中只看得到暈眩、聽得到聲音、記分板跳數字。
   */
  private onHit(m: ScoreMsg): void {
    const self = this.h.selfId()
    const target = typeof m.target === 'string' ? m.target : null
    if (!target) return
    const pose = this.h.poseOf(target === self ? null : target)
    this.h.dizzy(target === self ? null : target)
    if (pose) this.h.play('thud', Math.max(0, 1 - Math.hypot(pose.x - this.local.x, pose.z - this.local.z) / HEARING_RANGE))
    if (target !== self && m.by !== self) return
    const who = (id: string) => this.h.nameOf(id) ?? t('player.visitor')
    this.h.toast(m.reason === 'hit' && m.by ? t('score.hit', { name: who(m.by), target: who(target) }) : t('score.outOfCourt', { target: who(target) }))
  }

  /**
   * 躲避球一輪的狀態。換輪（第 1 輪 → 第 2 輪）一聲大磬；每一輪第一次看到倒數或開始計時時，隊員看到一次「你們進攻／防守」。
   * welcome 之後的補送、人不在演武場時不提示也不響。
   */
  onRound(m: RoundMsg): void {
    if (this.sportKey !== 'dodgeball') return
    const prev = this.round
    this.round = { ...m, times: [m.times[0], m.times[1]], goals: [m.goals[0], m.goals[1]] }
    const loud = this.zone === 'arena' && this.h.now() > this.quietUntil
    if (loud && prev && prev.no !== m.no) this.h.play('daqing')
    if ((m.phase === 'countdown' || m.phase === 'live') && this.cuedRound !== m.no) {
      this.cuedRound = m.no
      if (loud && this.myTeam !== 0) this.h.toast(t(this.myTeam - 1 === m.attack ? 'round.attack' : 'round.defend'))
    }
    this.h.changed()
  }

  private scoreText(m: ScoreMsg): string | null {
    const side = sideName(m.side)
    if (!side) return null
    if (m.reason === 'own_goal') return t('score.ownGoal', { side })
    if (m.reason === 'out') return t('score.out', { side })
    // fault：羽球是連擊，排球是同一隊第四次擊球
    if (m.reason === 'fault') return t(this.sportKey === 'volleyball' ? 'score.fourHits' : 'score.fault', { side })
    const name = m.by ? this.h.nameOf(m.by) : null
    if (m.reason === 'basket2' || m.reason === 'basket3') return name ? t(m.reason === 'basket3' ? 'score.basket3' : 'score.basket2', { side, name }) : t('score.goalNoName', { side })
    if (m.reason !== 'goal' && m.reason !== 'rally') return null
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

  /** 手上的東西變了。自己的只在人在演武場而且比賽進行中時提示（離開演武場、比賽結束被清掉時兩個條件之一已不成立）。 */
  onHold(m: { id: string; item: number }): void {
    const h = itemOf(m.item)
    if (m.id === this.h.selfId()) {
      const was = this.myHold
      this.myHold = h
      this.h.setHold(null, h)
      if ((h === ITEM_BASKETBALL || h === dodge.ITEM_DODGEBALL) && was !== h) this.startHolding()
      if (was === ITEM_BASKETBALL && h === 0) this.lostAt = this.h.now()
      // 籃球的撿起與離手看得到，不提示
      if (was !== h && this.active && (h === ITEM_RACKET || was === ITEM_RACKET)) this.h.toast(t(h ? 'hold.took' : 'hold.returned'))
    } else {
      // 自己的球剛沒了（同一步的兩則 hold）就換對方拿到：被抄走
      const tm = this.teams.get(m.id)
      if (h === ITEM_BASKETBALL && this.active && this.h.now() - this.lostAt < STEAL_WINDOW_MS && tm && tm !== this.myTeam) {
        this.lostAt = -Infinity
        this.h.toast(t('hold.stolen'))
      }
      if (h) this.holds.set(m.id, h)
      else this.holds.delete(m.id)
      this.h.setHold(m.id, h)
    }
    this.h.changed()
  }

  /** 球的幀：at 是伺服器時間（毫秒）。人不在演武場、沒在比賽時忽略。 */
  onBalls(m: { at: number; balls: readonly BallWireState[] }): void {
    const key = this.sportKey
    if (!key || this.zone !== 'arena') return
    this.view.onFrame(m.at, m.balls, this.h.now() + this.h.serverOffset(), SPORTS[this.layout]!.params, COURTS[key]!, this.pusher(key))
    const side = this.serving()
    if (side === null) return
    const cue = `${this.myTeam}:${side}`
    if (cue === this.cuedServe) return
    this.cuedServe = cue
    if (side === this.myTeam - 1 && this.h.now() > this.quietUntil) this.h.toast(t('serve.yourTurn', { side: sideName(side)! }))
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
      for (const msg of msgs) this.onHostMsg(msg)
      const frame = sendBalls && inArena ? this.host.frame(now) : null
      const decoded = frame && decodeBalls(frame)
      // 離線時的時基就是 performance.now()（serverOffset 為 0）
      if (decoded) this.onBalls({ at: now, balls: decoded.balls })
    }

    if (this.result && now >= this.result.until) this.result = null

    const key = this.sportKey
    this.h.props.update(key && inArena ? key : null, this.racketsLeft)
    if (key === 'basketball' && inArena) {
      this.updateBasketball(now, dt)
    } else if (key === 'dodgeball' && inArena) {
      this.updateDodgeball(dt)
    } else if (key && inArena && this.view.balls.length > 0) {
      this.h.balls.update(key, this.view.step(dt, SPORTS[this.layout]!.params, COURTS[key]!, this.pusher(key)), dt)
    } else {
      this.drawn.valid = false
      this.h.balls.update(null, [], dt)
    }
  }

  /**
   * 籃球：有人持球（hold）時球畫在他手上運著（本機跟著本機位置，遠端跟著畫面上的位置），否則照幀外插；
   * 剛離手、幀還是持球的那一則時停在手上等下一幀。撿起與離手時從上一幀畫的位置滑過去。另外處理持球倒數提示。
   */
  private updateBasketball(now: number, dt: number): void {
    const free = this.view.balls.length > 0 ? this.view.step(dt, SPORTS[this.layout]!.params, BASKETBALL_COURT, undefined, this.listen)[0] : undefined
    const d = this.drawn
    const id = this.holder()
    const pose = id === undefined ? null : this.h.poseOf(id)
    let x: number
    let y: number
    let z: number
    let held = false
    if (pose) {
      held = true
      const r = SPORTS[this.layout]!.params.radius
      const beat = Math.floor(now / 1000 / DRIBBLE_S)
      const s = Math.abs(Math.sin((Math.PI * now) / 1000 / DRIBBLE_S))
      x = pose.x + Math.sin(pose.heading) * DRIBBLE_AHEAD - Math.cos(pose.heading) * DRIBBLE_SIDE
      z = pose.z + Math.cos(pose.heading) * DRIBBLE_AHEAD + Math.sin(pose.heading) * DRIBBLE_SIDE
      y = r + (DRIBBLE_HAND_Y - r) * s
      if (beat !== this.dribbleBeat) {
        this.dribbleBeat = beat
        const far = Math.hypot(x - this.local.x, z - this.local.z)
        if (far < DRIBBLE_RANGE) this.h.play('dribble', 0.6 * (1 - far / DRIBBLE_RANGE))
      }
    } else if (free && !(d.valid && d.held && this.view.balls[0]!.still)) {
      ;({ x, y, z } = free)
    } else if (d.valid && d.held) {
      // 剛離手：等不是持球的那一幀
      held = true
      x = d.x
      y = d.y
      z = d.z
    } else {
      d.valid = false
      this.h.balls.update(null, [], dt)
      return
    }
    if (d.valid && held !== d.held) {
      const ox = d.x - x
      const oy = d.y - y
      const oz = d.z - z
      if (Math.hypot(ox, oy, oz) < HANDOFF_SNAP) Object.assign(d, { ox, oy, oz })
    }
    const k = Math.exp(-dt / HANDOFF_TAU)
    d.ox *= k
    d.oy *= k
    d.oz *= k
    if (Math.abs(d.ox) + Math.abs(d.oy) + Math.abs(d.oz) < 1e-4) d.ox = d.oy = d.oz = 0
    Object.assign(d, { x: x + d.ox, y: y + d.oy, z: z + d.oz, held, valid: true })
    const out = this.drawnOut[0]!
    out.x = d.x
    out.y = d.y
    out.z = d.z
    this.h.balls.update('basketball', this.drawnOut, dt)
    if (this.myHold === ITEM_BASKETBALL) this.warnDrop(now, HOLD_MAX_MS)
  }

  /** 自己持球時，剩 DROP_WARN_MS 起每秒提示一次掉球倒數。 */
  private warnDrop(now: number, maxMs: number): void {
    const left = Math.ceil((maxMs - (now - this.holdSince)) / 1000)
    if (left > 0 && left * 1000 <= DROP_WARN_MS && left !== this.warnedSecs) {
      this.warnedSecs = left
      this.h.toast(t('hold.dropSoon', { n: left }))
    }
  }

  /**
   * 躲避球（兩顆球）：hold 是 3 的人（本機跟著本機位置、遠端跟著畫面上的位置）各畫一顆抱在胸前，其餘照幀外插。
   * hold 與幀到達的先後不一定，所以畫的總數不超過幀裡的球數：剛被撿起、幀還沒更新的球（多出來的、離持球者最近的那顆）不畫；
   * 剛丟出、幀還說被持有的球畫在幀的位置補滿。撿起與離手不做滑順的銜接（直接跳）。
   */
  private updateDodgeball(dt: number): void {
    const now = this.h.now()
    const shown = this.view.balls.length > 0 ? this.view.step(dt, SPORTS[this.layout]!.params, DODGEBALL_COURT) : []
    const out = this.dodgeOut
    out.length = 0
    const holders: Array<string | null> = this.myHold === dodge.ITEM_DODGEBALL ? [null] : []
    for (const [id, h] of this.holds) if (h === dodge.ITEM_DODGEBALL) holders.push(id)
    for (const id of holders) {
      const p = this.h.poseOf(id)
      if (p) out.push({ x: p.x + Math.sin(p.heading) * DODGE_HOLD_AHEAD, y: dodge.HOLD_Y, z: p.z + Math.cos(p.heading) * DODGE_HOLD_AHEAD })
    }
    const hands = out.length
    const cap = this.view.balls.length
    const free = shown.filter((_, i) => !this.view.balls[i]!.still)
    const stale = shown.filter((_, i) => this.view.balls[i]!.still)
    while (free.length > 0 && hands + free.length > cap) {
      const near = (b: { x: number; z: number }) => Math.min(...out.map((o) => Math.hypot(o.x - b.x, o.z - b.z)))
      let k = 0
      for (let i = 1; i < free.length; i++) if (near(free[i]!) < near(free[k]!)) k = i
      free.splice(k, 1)
    }
    this.dodgeFree = free
    out.push(...free)
    for (const b of stale) if (out.length < cap) out.push(b)
    this.h.balls.update(out.length > 0 ? 'dodgeball' : null, out, dt)
    if (this.myHold === dodge.ITEM_DODGEBALL) this.warnDrop(now, DODGE_HOLD_MAX_MS)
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
      // 躲避球沒有獲勝分數（target 0），不顯示「先到 0」
      target: def && def.target ? def.target : null,
      secsLeft: this.on && this.endsAt ? Math.max(0, Math.ceil((this.endsAt - (this.h.now() + this.h.serverOffset())) / 1000)) : null,
      myTeam: this.myTeam,
      serving: this.serving(),
      result: res ? { winner: res.winner, score: [res.score[0], res.score[1]], round: res.round ? this.roundUi(res.round) : null } : null,
      round: this.on && this.round ? this.roundUi(this.round) : null,
    }
    return out
  }

  /** round 換成 performance.now 的時基（兩輪都有時間就是比賽打完了，計時停住）。 */
  private roundUi(m: RoundMsg): RoundUi {
    const off = this.h.serverOffset()
    const final = m.times[0] !== null && m.times[1] !== null
    return {
      no: m.no,
      attack: m.attack,
      phase: m.phase,
      hits: m.hits,
      goal: m.goal,
      elapsedMs: m.elapsedMs,
      startedAt: m.phase === 'live' && !final ? Math.round(m.at - off - m.elapsedMs) : null,
      countdownEndsAt: m.phase === 'countdown' && m.countdownEndsAt !== null ? Math.round(m.countdownEndsAt - off) : null,
      times: [m.times[0], m.times[1]],
      goals: [m.goals[0], m.goals[1]],
    }
  }

  /** UiState.match 的內容指紋（秒數、比分、結果變了就變），GameCore 據此決定要不要重推。 */
  uiKey(inArena: boolean): string {
    // 走近／走遠球拍架或籃球、拿到／放回時動作列的「拿」「擊」「投」要跟著變
    return `${JSON.stringify(this.ui(inArena))}|${inArena && this.local.valid && this.nearRack(this.local.x, this.local.z)}|${this.myHold}|${this.nearBall()}`
  }

  // ---------- 離線模式：自己當伺服器 ----------

  private selfView(): PlayerView {
    const l = this.local
    return { id: this.h.selfId(), n: 0, x: l.x, z: l.z, vx: l.vx, vz: l.vz, team: this.myTeam, jumped: this.h.now() - this.jumpedAt < JUMP_WINDOW_MS }
  }

  private onHostMsg(msg: MatchMsg | ScoreMsg | HoldMsg | RoundMsg): void {
    if (msg.t === 'match') this.onMatch(msg)
    else if (msg.t === 'score') this.onScore(msg)
    else if (msg.t === 'round') this.onRound(msg)
    else this.onHold(msg)
  }

  /** 開始／結束比賽（只限人在演武場）。不能開始時回傳原因代碼（同伺服器 error 的 code，例如躲避球只有一隊時的 need_teams）。 */
  offlineToggle(): string | null {
    if (this.zone !== 'arena') return null
    if (this.host.on) {
      const msg = this.host.stop()
      if (msg) this.onMatch(msg)
      return null
    }
    const now = this.h.now()
    const err = this.host.startError(this.h.arenaLayout(), this.local.valid ? [this.selfView()] : [])
    if (err) return err
    const msg = this.host.start(this.h.arenaLayout(), now)
    if (msg) this.onMatch(msg)
    // 輪流進攻的運動開賽時就送第一則 round（倒數），不必等倒數結束
    const round = this.host.roundMessage(now)
    if (round) this.onRound(round)
    return null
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
