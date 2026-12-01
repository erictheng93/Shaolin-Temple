import type { MessageKey } from '../../i18n'
import type { SpotContext } from '../world/worship'
import type { Pose, ZoneId } from '../world/zones'

/**
 * 玩家可執行的動作定義。玩法定案後，新動作只需註冊一筆定義，UI 動作列、動畫、音效、網路確認都會自動接上。
 */
export interface GameActionDef {
  id: string
  /** 按鈕文字的字典 key（i18n），顯示當下才由 GameCore 以 t() 解析，切換語言立即生效。 */
  label: MessageKey
  /** 按鈕上的單字或符號，選填。 */
  glyph?: string
  /** 兩次執行之間的最短間隔（毫秒）。伺服器仍會驗證，這裡只是避免無效請求。 */
  cooldownMs: number
  /** 動畫片段名稱，對應 AnimationSystem 的片段表。 */
  animation: string
  /** 施放時隨機選取，片段名稱同時是多人協定的動作 id。 */
  variants?: readonly [string, string]
  /** 動畫持續時間（毫秒）。 */
  durationMs: number
  /** 執行期間是否鎖住移動。 */
  locksMovement?: boolean
  /** 音效名稱，對應 AudioManager 的音效表。 */
  sound?: string
  /** 伺服器確認後的本地效果（例如更新計數）。 */
  onConfirmed?: () => void
  /**
   * 依場景判斷能不能用：可用回傳 null，不可用回傳給玩家看的原因（按鈕變暗，按下時提示原因）。
   * 原因在呼叫當下以 t() 取得（GameCore 每次推送 UiState 與按下時都會重新呼叫），不要在定義時先算好字串。
   * 只依場景判斷，因為 UI 是低頻摘要，不隨位置每幀更新。
   */
  unavailableReason?: (zone: ZoneId) => string | null
  /**
   * 需要先走到定點再執行：回傳站位與面向，角色會自動走過去、轉向後才開始動作（冷卻、動畫、送出都從抵達時算起）；
   * 回傳字串表示現在找不到可用的點（提示玩家原因，在呼叫當下以 t() 取得）。
   */
  approach?: (ctx: SpotContext) => Pose | string
  /**
   * 搭配 approach：抵達定點時還要等多久才開始（毫秒，0 表示立刻開始；沒有這個回呼就是立刻開始）。
   * 大於 0 時角色站到定點上就位等候（提示一次），GameCore 每幀以目前時間重新呼叫，回傳 0 的那一幀才開始動作
   * （冷卻、動畫、送出都從那時算起）；等候中玩家自己移動、點擊地面、按任何動作或切換場景即取消。
   */
  startWait?: (now: number) => number
  /**
   * 可提前結束的鎖定動作（需搭配 locksMovement）：鎖定期間玩家用方向鍵、搖桿或按任何動作時立即結束，
   * 改為執行這個動作 id（通常是 hidden 的「起身」）。它和一般動作一樣送給伺服器並轉送給同場景的人，
   * 其他玩家收到後原本的動作片段被取代、解除鎖定，畫面上也停止。按的若是同一個動作，只結束、不重新開始。
   */
  endAction?: string
  /** 不顯示在動作列（例如只用來結束其他動作的「起身」）。 */
  hidden?: boolean
  /**
   * 現在要不要出現（動作列與按鍵）：回傳 false 時和 hidden 一樣不列出、按了也不執行。
   * 用於只在某種比賽進行中才有的運動動作；狀態改變時由擁有者要求重新推送 UiState。
   */
  shown?: () => boolean
  /** 送出時附帶的資料（上行 action 的 data）。只有運動動作可帶，內容是 { dir }。 */
  data?: () => Record<string, unknown>
}

export class ActionRegistry {
  private defs = new Map<string, GameActionDef>()
  private lastPerformed = new Map<string, number>()
  private listeners = new Set<() => void>()

  register(def: GameActionDef): () => void {
    if (this.defs.has(def.id)) throw new Error(`動作 ${def.id} 已註冊`)
    this.defs.set(def.id, def)
    this.notify()
    return () => {
      this.defs.delete(def.id)
      this.lastPerformed.delete(def.id)
      this.notify()
    }
  }

  get(id: string): GameActionDef | undefined {
    return this.defs.get(id)
  }

  playback(id: string): GameActionDef | undefined {
    const direct = this.get(id)
    if (direct) return direct
    for (const def of this.defs.values()) {
      if (def.variants?.includes(id)) return { ...def, id, animation: id }
    }
  }

  list(): GameActionDef[] {
    return [...this.defs.values()]
  }

  /** 冷卻結束的時間（毫秒）；從未執行過為 0。 */
  readyAt(id: string): number {
    const def = this.defs.get(id)
    const last = this.lastPerformed.get(id)
    return def && last !== undefined ? last + def.cooldownMs : 0
  }

  /** 剩餘冷卻時間（毫秒），0 表示可執行。 */
  cooldownLeft(id: string, now: number): number {
    const def = this.defs.get(id)
    const last = this.lastPerformed.get(id)
    if (!def || last === undefined) return 0
    return Math.max(0, last + def.cooldownMs - now)
  }

  /** 嘗試開始執行；冷卻中或未註冊時回傳 false。 */
  tryBegin(id: string, now: number): GameActionDef | null {
    const def = this.defs.get(id)
    if (!def || this.cooldownLeft(id, now) > 0) return null
    this.lastPerformed.set(id, now)
    if (def.variants) {
      const variant = def.variants[Math.random() < 0.5 ? 0 : 1]
      return { ...def, id: variant, animation: variant }
    }
    return def
  }

  /** 動作列表變動時通知（UI 用）。 */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private notify(): void {
    for (const fn of this.listeners) fn()
  }
}
