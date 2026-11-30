// 運動規則的共用型別。規則是純邏輯（不碰 DOM、Three.js、網路），mock 伺服器與離線模式直接用 TS 版，
// Rust 伺服器在 server/src/sports/ 逐行對照，以 server/tests/football-script.json 等固定資料鎖住。
// 只 import 型別與帶副檔名的檔，Node 可以直接載入。
import type { Ball } from '../ball.ts'

/** 規則看到的玩家：只含人在演武場、步行中（沒有被鎖定在別的場景）的在線玩家。 */
export interface PlayerView {
  id: string
  /** 房內短編號；處理順序依它由小到大。 */
  n: number
  x: number
  z: number
  /** 目前的移動速度（m/s），由主機以最近兩筆位置推得；站著不動為 0。 */
  vx: number
  vz: number
  /** 0 觀戰、1 龍隊、2 虎隊。 */
  team: number
  /** 最近一次 jump 動作開始後 JUMP_MS（650 ms）內；主機依動作時間判斷。省略視為 false。 */
  jumped?: boolean
}

/** 場上的一顆球：物理狀態加上廣播用的旗標。 */
export interface SportBall extends Ball {
  /** 球號（同一場比賽內固定）。 */
  id: number
  /** 凍結：不模擬、碰不到（開球前、回到中圈後的等待）。 */
  frozen: boolean
  /** 持有者的短編號；沒人持有為 0xff。 */
  holder: number
}

/** 規則回報的結果，由主機（房間）套用與廣播。side：0 龍、1 虎。 */
export type Outcome =
  /** points 省略為 1 分（籃球是 2 或 3）。 */
  | { t: 'score'; side: number; by?: string; target?: string; reason: string; points?: number }
  /** 某位玩家手上的東西變了（0 沒有、1 羽球拍、2 籃球、3 躲避球）。主機記到玩家身上並廣播 hold。 */
  | { t: 'hold'; id: string; item: number }
  /** 輪次的狀態變了（躲避球）。主機加上時間後廣播 round。 */
  | ({ t: 'round' } & RoundState)
  /** 規則自己決定比賽結束（躲避球兩輪打完）。winner：0 龍、1 虎、2 平手。 */
  | { t: 'end'; winner: number }

/** 輪流進攻的運動（躲避球）一輪的狀態。時間是毫秒；times／goals 的索引是進攻方，還沒打完的是 null。 */
export interface RoundState {
  /** 第幾輪（1、2）。 */
  no: number
  /** 進攻方：0 龍、1 虎。 */
  attack: number
  phase: 'countdown' | 'live' | 'waiting'
  /** 倒數還剩多久；不是 countdown 時為 0。 */
  countdownMs: number
  hits: number
  /** 這一輪的目標次數；還沒開始計時為 0。 */
  goal: number
  elapsedMs: number
  times: [number | null, number | null]
  goals: [number | null, number | null]
}

/** 一種運動的規則。每場比賽建立一個新的。 */
export interface Sport {
  readonly balls: SportBall[]
  /** 往前一步（BALL_DT）。players 依 n 由小到大。 */
  step(players: ReadonlyArray<PlayerView>): Outcome[]
  /** 運動動作（kick／hit／shoot／grab）。dir 是出手方向（弧度，與 heading 同定義）。接受回傳 null，拒絕回傳原因代碼。 */
  action(who: PlayerView, action: string, dir: number): string | null
  /** 輪流進攻的運動才有：目前這一輪的狀態（welcome 之後補送用）。 */
  round?(): RoundState
}

/** 玩家的 team 對應的 side（team = side + 1）；觀戰為 -1。 */
export const sideOf = (team: number): number => team - 1
