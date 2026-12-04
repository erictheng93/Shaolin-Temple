import type { AnimationSystem } from '../anim/AnimationSystem'
import type { AudioManager } from '../audio/AudioManager'
import type { Emitter } from '../core/Emitter'
import type { MessageKey } from '../../i18n'
import type { MeritReason } from '../world/merit'
import type { ActionRegistry } from './ActionRegistry'

export interface GameEvents extends Record<string, unknown> {
  /**
   * 任一玩家（含自己）開始執行動作。local 表示是本機玩家；zone 是執行者所在場景；
   * startedAt 是動作開始的時間（performance.now 毫秒，遠端玩家已換算成本機時間）。
   * x、z 是收到當下的位置：遠端玩家的最後一筆位置通常比動作晚一個 tick 到，需要準確位置時改用 playerPosition()。
   */
  actionPerformed: { playerId: string; actionId: string; local: boolean; zone: string; startedAt: number; x: number; z: number }
  /**
   * 收到房間快照（welcome：進房、重連、斷線恢復與重新整理都走這裡）後送一次：快照裡每位遠端玩家最近一次的動作，
   * 角色已直接照 startedAt 套上動作片段與鎖定（不送 actionPerformed，所以不補播聲音、不補效果）。
   * 可能已經結束（伺服器保留每人最後一個動作），需要時依 startedAt 自行判斷；順序不保證。沒有動作時 actions 為空陣列。
   */
  snapshotActions: { actions: Array<{ playerId: string; actionId: string; zone: string; startedAt: number; x: number; z: number }> }
  playerJoined: { id: string; name: string }
  playerLeft: { id: string }
}

/**
 * 玩法模組可使用的介面。刻意保持很小：玩法定案時再依需求擴充，不預先暴露內部系統。
 */
export interface GameplayApi {
  actions: ActionRegistry
  animations: Pick<AnimationSystem, 'registerClip'>
  audio: Pick<AudioManager, 'loadSfx' | 'defineSfx' | 'play'>
  events: Pick<Emitter<GameEvents>, 'on'>
  /** 顯示一則提示（text 是已經以 t() 解析好的字串）。 */
  toast(text: string): void
  /** 在 HUD 顯示或更新一項數值；label 是字典 key（顯示當下才翻譯）；value 為 null 時移除。 */
  setStat(key: string, label: MessageKey, value: string | number | null): void
  /** 本機功德帳本：依規則增減（world/merit.ts 的 MERIT_RULES）、讀目前值、訂閱變動（回傳取消訂閱）。 */
  merit: { value(): number; add(reason: MeritReason): void; onChange(cb: (v: number) => void): () => void }
  /**
   * 觸發場景中的互動物件效果：庭院的鐘擺動（strength 是擺動強度的倍率，預設 1）；撞木依 startedAt（performance.now 毫秒）開始的撞鐘時間軸擺動
   * （world/bell.ts 的 strikerAngle，撞到鐘的時刻由呼叫端另外呼叫 swingBell；與目前時間軸相差 BELL_JOIN_MS 內視為同一聲、不重來）；
   * 在香爐（CENSERS 的 id）插一支香；lightning 在玩家（自己或遠端；自己的 id 在離線時是 'local'）身上畫從 startedAt
   * （performance.now 毫秒）開始的雷擊：閃電、閃白、頭頂冒煙與焦黑（被劈的是自己時另加鏡頭震動）。
   */
  scene: {
    swingBell(strength?: number): void
    strikeBell(startedAt: number): void
    offerIncense(censerId: string): void
    lightning(playerId: string, startedAt: number): void
  }
  /**
   * 以程式觸發已註冊的動作（包含 hidden 的動作），走一般的冷卻、動畫、送出與 ack 路徑：
   * 先取消走向定點與就位等候、提前結束可結束的鎖定動作（誦經先送出 endAction），再開始。開車中或場景切換中不做事。
   */
  trigger(actionId: string): void
  /**
   * 此刻的天氣與本機狀態：level 是暴雨強度 0～1（core/weather.ts，開發用 ?storm=1 強制 1）；outdoor 是本機在戶外場景；
   * riding 是本機在開車；visible 是分頁在前景而且不在場景切換中。
   */
  weather(): { level: number; outdoor: boolean; riding: boolean; visible: boolean }
  /**
   * 伺服器時間 − performance.now()（毫秒），離線時為 0。各客戶端以伺服器時間對齊共同的節拍（例如誦經的木魚），
   * 只差時鐘同步的誤差（約半個來回時間）。
   */
  clockOffset(): number
  /** 自己的玩家座標。 */
  localPosition(): { x: number; z: number }
  /**
   * 玩家目前的位置與場景（自己或遠端；遠端取最新收到的位置，不是插值中的顯示位置）。找不到時回傳 null。
   * 自己的 id 在離線時是 'local'。
   */
  playerPosition(playerId: string): { x: number; z: number; zone: string } | null
  /**
   * 把玩家（自己或遠端；自己的 id 在離線時是 'local'）目前正在做的 actionId 改成從 startedAt（performance.now 毫秒）開始：
   * 動作片段的進度與鎖定移動的結束時刻（locksMovement 的 lockedUntil）一起改，片段可能因此一次跳到新的進度。
   * 冷卻不變（仍從實際開始算）。對照不到玩家、或他已不在做這個動作時不做事。
   * 用於讓多人一起做的動作對齊同一條時間軸（例如合力敲鐘的加入者對齊開啟者）。
   */
  retimeAction(playerId: string, actionId: string, startedAt: number): void
  /**
   * 演武場的比賽：current() 是人在演武場而且比賽進行中時的運動 key（'football'…），否則 null（運動動作的 shown 用它）；
   * aimDir() 是此刻的出手方向（弧度，與 heading 同定義）：有搖桿或方向鍵輸入時取輸入的世界方向，沒有就是角色面向。
   * holding() 是自己手上拿的東西（hold：0 沒有、1 羽球拍、2 籃球、3 躲避球）；nearRack() 是本機離任一球拍架 RACK_REACH 內（只看距離）；
   * nearBall() 是籃球比賽中本機在撿得到的球或對方持球者的抄球距離內（只看距離），躲避球比賽中是本機在進攻方、手上沒球、離撿得到的球夠近；team() 是自己的隊伍（0 觀戰、1 龍、2 虎）。
   */
  sport: { current(): string | null; aimDir(): number; holding(): number; nearRack(): boolean; nearBall(): boolean; team(): number }
}

/**
 * 玩法模組：install 時註冊動作、動畫、音效與事件，回傳的函式負責全部清除。
 */
export interface GameplayModule {
  id: string
  install(api: GameplayApi): () => void
}
