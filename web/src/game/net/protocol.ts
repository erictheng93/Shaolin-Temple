/**
 * 前端與 Rust 伺服器之間的訊息格式（協定版本 6）。
 *
 * 位置廣播 moves／sync 與動作廣播 action 是 WebSocket 二進位幀（格式與位元組配置見 binaryFrame.ts），
 * 其餘訊息與所有上行都是 JSON 文字。編碼集中在 encode()/decode()；decode() 依收到的是字串或 ArrayBuffer 分流並驗證。
 * 與 Rust 伺服器共用固定資料 server/tests/protocol-v6.json；增修規格見 docs/BACKEND_TASKS.md「協定增修」與 T8。
 *
 * 版本：前端與伺服器的協定版本不同時，前端在 hello 時收到 error unsupported_version，
 * 不再重連並提示重新整理，不會出現「連上了但訊息解不開」的靜默故障。
 *
 * 語意分類：
 * - 可取代：move/stop。尚未送出的舊位置可被新位置覆蓋。
 * - 需確認：action。帶 reqId，伺服器以 reqId 去重並回 ack，重試不會重複執行。
 * - 改名：rename 也是可取代（未送出的舊改名被新的蓋掉）；伺服器清理名字後以 name 廣播給同房所有人（含本人、不分場景）。
 *   斷線恢復時伺服器採用 hello.name，所以客戶端改名後之後的 hello 都帶新名字。
 *
 * 身份（v4）：hello.session 是登入後拿到的權杖（選填）；welcome.auth 回報伺服器認定的身份。
 * 帶了 session 卻收到 auth 'guest' 代表權杖失效，客戶端清掉權杖並以訪客身份繼續。
 *
 * 位置廣播：
 * - 玩家加入房間時伺服器指派房內短編號 n（0～127，離開後回收）；moves／sync 以 n 取代字串 id。
 *   客戶端以 welcome／join 建立 n → 玩家對照，leave 時移除，對照不到的 n 直接忽略。
 * - moves 是增量（只含有變動的玩家）；sync 是整批校正（收件人所在場景的所有其他玩家），客戶端直接套用、不插值。
 * - moves／sync／action 只送給同場景玩家；zone／join／leave 送給同房所有人。
 * - action 幀以 n 指稱執行者、以一個 byte 的編號指稱動作、只帶 startedAt 的低 32 位元；decode() 以 DecodeContext
 *   （FrameContext：由 welcome／join／leave 維護 n → id，由 welcome／pong 估計伺服器時間）還原成與 v2 相同的
 *   { t: 'action', playerId, id, startedAt }，上層看不出差別。
 * - 上行 move／stop 的座標與 heading 四捨五入到 0.01（JSON）。下行 moves／sync 的座標精度 0.01 公尺、heading 一格 2π/256。
 */

import {
  FRAME_ACTION,
  FRAME_BALLS,
  FRAME_CARS,
  FRAME_MOVES,
  FRAME_SYNC,
  MAX_CARS,
  MAX_MOVES_PER_MESSAGE,
  MAX_SHORT_ID,
  decodeAction,
  decodeBalls,
  decodeBatch,
  decodeCars,
  unwrapStartedAt,
  type BallWireState,
  type CarWireState,
  type MoveTuple,
} from './binaryFrame'
import { isTitleTrack } from '../world/titles'
import { clampMeritWire } from '../world/merit'

export { MAX_MOVES_PER_MESSAGE, MAX_SHORT_ID, MAX_CARS, type MoveTuple, type CarWireState, type BallWireState }

export const PROTOCOL_VERSION = 6
/** 單則訊息上限（bytes）。超過即丟棄，伺服器端也應設相同上限。 */
export const MAX_MESSAGE_BYTES = 16 * 1024
/**
 * 伺服器對客戶端字串欄位的上限（UTF-8 bytes，見 server/src/protocol.rs）。超過時整則被視為無效訊息，
 * 10 秒內累積 21 則無效訊息會被斷線。前端產生的值都遠低於這些上限。
 */
export const CLIENT_STRING_LIMITS = { reqId: 128, resumeToken: 128, actionId: 32, zone: 32, rawName: 256, chatRaw: 512, session: 512 } as const

/** 伺服器認定的身份（welcome.auth）。 */
export type AuthKind = 'guest' | 'google' | 'line'
const AUTH_KINDS: readonly string[] = ['guest', 'google', 'line']

export interface Title { track: string; tier: number }

export interface PlayerSnapshot {
  id: string
  /** 房內短編號（0～127），moves／sync 以此指稱玩家。 */
  n: number
  name: string
  x: number
  z: number
  /** 面向角度（弧度）。 */
  heading: number
  /** 玩家目前正在進行的動作，沒有則省略。 */
  action?: { id: string; startedAt: number }
  broom?: boolean
  /** 所在場景（'courtyard'、'hall'…）；省略時視為 'courtyard'。 */
  zone?: string
  /**
   * 衣裝編號。伺服器一律送出；省略（舊伺服器）時視為 0。下行只要是 0～255 的整數就接受（見 isOutfitWire），
   * 不認得的編號（比這個分頁新的衣裝）顯示時經 normalizeOutfit 落回預設衣裝。
   */
  outfit?: number
  /** 功德（0..MERIT_MAX）。省略（舊伺服器）視為 0；decode 後已夾到上限。 */
  title?: Title
  merit?: number
  /** 演武場的隊伍：0 觀戰、1 龍隊、2 虎隊。省略視為 0；下行 0～255 的整數都收，不認得的當觀戰。 */
  team?: number
  /** 手上拿的東西：0 沒有、1 羽球拍（只能加在尾端）。省略視為 0；下行 0～255 的整數都收，不認得的當沒拿。 */
  hold?: number
}

/** 隊伍數（含觀戰）：上行 team 只送 0..TEAM_COUNT-1，伺服器同樣嚴格驗證。 */
export const TEAM_COUNT = 3
export const isTeam = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < TEAM_COUNT
/** 下行的小整數欄位（team、layout、比分）：0～255 的整數都收，之後擴充時舊分頁不會整則解不出來。 */
const isByte = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255
/** 非負整數（毫秒、次數）。 */
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const isPairOrNull = (v: unknown): boolean => Array.isArray(v) && v.length === 2 && v.every((n) => n === null || isCount(n))
const isScore = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && isByte(v[0]) && isByte(v[1])

/**
 * 衣裝數量：編號 0..OUTFIT_COUNT-1，新增衣裝只能加在尾端。外觀由客戶端決定，伺服器只驗證範圍、保存、轉送；
 * 與 Rust 的 OUTFIT_COUNT 由固定資料鎖住。
 */
export const OUTFIT_COUNT = 8

/** 是不是這個版本認得的衣裝編號（範圍內的整數）。上行（hello、outfit）只送這種值，伺服器同樣嚴格驗證。 */
export const isOutfit = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < OUTFIT_COUNT

/** 下行衣裝編號的上限（含）。 */
export const MAX_WIRE_OUTFIT = 255

/**
 * 下行（快照、outfit 廣播）的衣裝編號是否有效：0～MAX_WIRE_OUTFIT 的整數即可。
 * 刻意比 isOutfit 寬鬆：伺服器新增衣裝後，還沒重新整理的舊分頁仍收得到 welcome／join，不認得的編號顯示為預設衣裝。
 */
export const isOutfitWire = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_WIRE_OUTFIT

/** 車種數量：4 種（小沙彌、白象、青獅、金剛），新增車種只能加在尾端。 */
export const KIND_COUNT = 4

export const isCarKind = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < KIND_COUNT

export const isCarId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < MAX_CARS

export interface CarSnapshot {
  c: number
  kind: number
  driver: string | null
  x: number
  z: number
  heading: number
  fadeAt: number | null
}

export type CarState = CarWireState

export type BroomOp = 'take' | 'return' | 'drop' | { give: string }

export type ClientMessage =
  | { t: 'broom'; op: BroomOp }
  /**
   * outfit：目前衣裝；缺少或無效時伺服器當作 0（恢復連線時缺少則沿用保存的衣裝）。
   * session：登入後的權杖（選填，上限 512 UTF-8 bytes）；沒有就不帶這個欄位。
   */
  | { t: 'hello'; v: number; name: string; resumeToken?: string; outfit?: number; merit?: number; session?: string }
  /** 進場後改名（可取代）。伺服器清理並限制頻率，結果以 name 訊息廣播。 */
  | { t: 'rename'; name: string }
  | { t: 'move'; x: number; z: number; heading: number; seq: number }
  | { t: 'stop'; x: number; z: number; heading: number; seq: number }
  | { t: 'action'; reqId: string; id: string; data?: Record<string, unknown> }
  /** 切換場景：x/z/heading 為進入新場景後的位置（出入口的 spawn）。伺服器應驗證玩家確實站在出入口。 */
  | { t: 'zone'; zone: string; x: number; z: number; heading: number }
  | { t: 'ping'; ts: number }
  /** 文字聊天：伺服器清理後廣播給同房所有玩家（含發話者，發話者以回音為準）。 */
  | { t: 'chat'; text: string }
  /** 更換衣裝（不需 reqId／ack）：伺服器驗證、限速（同聊天）、與目前相同不廣播，否則廣播 outfit 給同房所有人（含本人）。 */
  | { t: 'outfit'; outfit: number }
  /** 回報自己的功德（0..MERIT_MAX 的整數）：伺服器驗證、限速（同聊天）、與目前相同不廣播，否則廣播 merit 給同房所有人（含本人）。 */
  | { t: 'title'; track: string | null }
  | { t: 'merit'; merit: number }
  /** 領車：需在檔口範圍內；車種由伺服器依 shared/vehicles.json 的 weight 隨機分配（額滿的車種不參與）。 */
  | { t: 'claim' }
  /** 上車（帶 car: 0..15）或下車（缺少 car 或 null）。 */
  | { t: 'ride'; car?: number | null }
  /** 碰碰車搖桿輸入：dir 角度量化（0..255，一格 2π/256）、mag 搖桿推量量化（0..255）、seq 序號（0..65535）。 */
  | { t: 'drive'; seq: number; dir: number; mag: number }
  /** 手動開關廟會時段（暫時的功能，任何玩家都能按）：伺服器記住後廣播 fair 給同房所有人；之後不再依時鐘，直到伺服器重啟。 */
  | { t: 'fair'; open: boolean }
  /** 切換演武場佈置：伺服器只接受在演武場的玩家、值與目前不同時才廣播 arena 給同房所有人（含本人）。 */
  | { t: 'arena'; layout: number }
  /** 開始／結束比賽：伺服器只接受在演武場的玩家、佈置有規則、而且與目前狀態不同的請求，之後廣播 match。 */
  | { t: 'match'; on: boolean }
  /** 選隊（0 觀戰、1 龍隊、2 虎隊）：伺服器只接受在演武場的玩家、值與目前不同時才廣播 team 給同房所有人（含本人）。 */
  | { t: 'team'; team: number }

export type ServerMessage =
  | { t: 'broom'; id: string; held: boolean; to?: string }
  | {
      t: 'welcome'
      selfId: string
      room: string
      resumeToken: string
      serverTime: number
      players: PlayerSnapshot[]
      cars: CarSnapshot[]
      /** 伺服器認定的身份；帶了 session 卻是 'guest' 代表權杖失效。 */
      auth: AuthKind
    }
  | { t: 'join'; player: PlayerSnapshot }
  | { t: 'leave'; id: string }
  | { t: 'move'; id: string; x: number; z: number; heading: number; moving: boolean }
  /** 批次位置（二進位幀）：伺服器每個 tick 一則，只含有變動的玩家。元素為 [n, x, z, heading, moving(0|1)]。 */
  | { t: 'moves'; m: MoveTuple[] }
  /**
   * 整批位置校正（二進位幀；切換場景後、moves 被丟棄後）：直接套用位置、面向與移動狀態，不插值。
   * 若含收件人自己的短編號，代表伺服器拒絕了他送出的位置，須回到這個位置。
   */
  | { t: 'sync'; m: MoveTuple[] }
  /**
   * 其他玩家開始一個動作（二進位幀，解碼時以 DecodeContext 還原 playerId 與絕對 startedAt）。
   * startedAt 是伺服器的 Unix 毫秒。幀不帶 data（上行只有運動動作 kick／hit／shoot／grab 可帶 data.dir，其他動作伺服器只接受空的 data）。
   */
  | { t: 'action'; playerId: string; id: string; startedAt: number; data?: Record<string, unknown> }
  | { t: 'ack'; reqId: string; ok: boolean; reason?: string }
  /** 某玩家切換場景。 */
  | { t: 'zone'; id: string; zone: string; x: number; z: number; heading: number }
  | { t: 'pong'; ts: number; serverTime: number }
  /** 聊天廣播（同房、不分場景、含發話者）。at 是伺服器 Unix 毫秒。 */
  | { t: 'chat'; id: string; text: string; at: number }
  /** 某玩家更換衣裝（同房、不分場景、含本人）。 */
  | { t: 'outfit'; id: string; outfit: number }
  /** 某玩家的功德改了（同房、不分場景、含本人）；decode 後已夾到 MERIT_MAX。 */
  | ({ t: 'title'; id: string } & (Title | { track: null }))
  | { t: 'titles'; unlocked: Record<string, number> }
  | { t: 'merit'; id: string; merit: number }
  /** 某玩家（含自己）的名字改了；name 是伺服器清理後的結果。送給同房所有人、不分場景。 */
  | { t: 'name'; id: string; name: string }
  | { t: 'error'; code: string; message: string }
  /** 車輛狀態快照更新（產生、認領、上車、下車、淡出）。 */
  | ({ t: 'car' } & CarSnapshot)
  /** 車輛移除（淡出結束後完全回收）。 */
  | { t: 'carGone'; c: number }
  /** 撞擊衝量提示。 */
  | { t: 'knock'; id: string; x: number; z: number; toX: number; toZ: number; at: number }
  /** 碰碰車動態物理幀（二進位幀）。 */
  | { t: 'cars'; ack: number; cars: CarState[] }
  /** 廟會時段被手動開啟或關閉（同房所有人；有手動狀態時 welcome 之後也補送一則）。沒收到過就依時鐘。 */
  | { t: 'fair'; open: boolean }
  /** 演武場佈置被切換（同房所有人；佈置不是 0 時 welcome 之後也補送一則）。 */
  | { t: 'arena'; layout: number }
  /**
   * 比賽開始或結束（同房所有人；進行中時 welcome 之後也補送一則）。endsAt 是時間到的伺服器 Unix 毫秒（有時間限制且 on 時才帶）；
   * winner（0 龍、1 虎、2 平手）只在分出結果而結束時帶。
   */
  | { t: 'match'; on: boolean; layout: number; score: [number, number]; endsAt?: number; winner?: number }
  /** 得分（同房所有人）。side 0 龍、1 虎；by 是得分的玩家、target 是被打中的玩家（都可省略）；reason 是字串代碼。 */
  | { t: 'score'; score: [number, number]; side: number; by?: string; target?: string; reason: string }
  /** 某玩家（含自己）換隊（同房所有人、不分場景）。離開演武場或斷線時伺服器清成 0 並廣播。 */
  | { t: 'team'; id: string; team: number }
  /** 某玩家手上的東西變了（同房所有人、不分場景）。離開演武場、斷線、比賽結束時伺服器清成 0 並廣播。 */
  | { t: 'hold'; id: string; item: number }
  /**
   * 輪流進攻的運動（躲避球）一輪的狀態（同房所有人；每次狀態改變時送，比賽進行中 welcome 之後接在 match 後面補送一則）。
   * no 第幾輪（1、2）、attack 進攻方（0 龍、1 虎）；at 是伺服器送出的 Unix 毫秒，live 時顯示的計時 = elapsedMs + (現在的伺服器時間 − at)；
   * countdownEndsAt 只在 countdown 時不是 null；goal 還沒決定時為 0；times／goals 的索引是進攻方，還沒打完的是 null。
   */
  | {
      t: 'round'
      no: number
      attack: number
      phase: 'countdown' | 'live' | 'waiting'
      at: number
      countdownEndsAt: number | null
      hits: number
      goal: number
      elapsedMs: number
      times: [number | null, number | null]
      goals: [number | null, number | null]
    }
  /** 球的狀態（二進位幀，只送給在演武場的人）。at 是伺服器 Unix 毫秒（由 DecodeContext 還原）。 */
  | { t: 'balls'; at: number; balls: BallWireState[] }

/** 演武場佈置數量（空場、足球、羽球、籃球、排球、躲避球）：編號 0..ARENA_LAYOUT_COUNT-1，與 Rust 的 ARENA_LAYOUT_COUNT 由固定資料鎖住。 */
export const ARENA_LAYOUT_COUNT = 6

/** 上行（arena）只送這種值，伺服器同樣嚴格驗證。 */
export const isArenaLayout = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < ARENA_LAYOUT_COUNT

/** 下行寬鬆：0～255 的整數都收，之後新增佈置時舊分頁不會整則解不出來（由 GameCore 當作空場）。 */
export const isArenaLayoutWire = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 255

/** 聊天訊息的字元上限（Unicode 字元），與伺服器一致。 */
export const CHAT_MAX_CHARS = 80

/**
 * 聊天文字清理，規則與伺服器相同：移除控制字元與雙向覆寫字元、壓縮空白、trim、截到 CHAT_MAX_CHARS 個 Unicode 字元。
 * 結果為空字串代表應丟棄。
 */
export function sanitizeChat(text: string): string {
  // 與 server/src/protocol.rs 的 clean_chat 同一組字元：先移除零寬／雙向字元（否則會在兩個空白之間留下雙空格），
  // 再把空白（含 \t \n）壓成單一空格，最後移除剩下的控制字元。
  const cleaned = text
    .replace(/[​-‏‪-‮⁦-⁩﻿]/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()
  return Array.from(cleaned).slice(0, CHAT_MAX_CHARS).join('').trim()
}

/** 聊天限速（突發 3 則、每 2 秒補 1 則），客戶端與伺服器相同；超出的訊息不送出。 */
export class ChatLimiter {
  private tokens: number
  private last: number
  constructor(
    private readonly clock: () => number = () => performance.now(),
    private readonly burst = 3,
    private readonly refillMs = 2000,
  ) {
    this.last = clock()
    this.tokens = burst
  }

  /** 取得一個額度；沒有額度回傳 false。 */
  tryTake(): boolean {
    const now = this.clock()
    this.tokens = Math.min(this.burst, this.tokens + (now - this.last) / this.refillMs)
    this.last = now
    if (this.tokens < 1) return false
    this.tokens -= 1
    return true
  }
}

export function encode(msg: ClientMessage): string {
  if (msg.t === 'title' && msg.track !== null && !isTitleTrack(msg.track)) throw new Error('Unknown title track')
  return JSON.stringify(msg)
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length <= 256
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const isShortId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_SHORT_ID

const isTier = (v: unknown): v is number => v === 1 || v === 2 || v === 3
const isTitle = (v: unknown): v is Title => isObj(v) && isStr(v.track) && isTier(v.tier)

function isPlayer(v: unknown): v is PlayerSnapshot {
  if (!isObj(v)) return false
  if (!isStr(v.id) || !isShortId(v.n) || !isStr(v.name) || !isNum(v.x) || !isNum(v.z) || !isNum(v.heading)) return false
  if (v.zone !== undefined && !isStr(v.zone)) return false
  if (v.broom !== undefined && typeof v.broom !== 'boolean') return false
  if (v.outfit !== undefined && !isOutfitWire(v.outfit)) return false
  if (v.title !== undefined && !isTitle(v.title)) return false
  if (v.merit !== undefined && clampMeritWire(v.merit) === null) return false
  if (v.team !== undefined && !isByte(v.team)) return false
  if (v.hold !== undefined && !isByte(v.hold)) return false
  if (v.action === undefined) return true
  return isObj(v.action) && isStr(v.action.id) && isNum(v.action.startedAt)
}

/** 快照的功德夾到上限（isPlayer 已確認是非負整數）；沒有 merit 就原樣回傳。 */
function clampPlayerMerit(p: PlayerSnapshot): PlayerSnapshot {
  const merit = clampMeritWire(p.merit)
  return merit === null || merit === p.merit ? p : { ...p, merit }
}

function isCarSnapshot(v: unknown): v is CarSnapshot {
  if (!isObj(v)) return false
  if (!isCarId(v.c) || !isCarKind(v.kind)) return false
  if (v.driver !== null && !isStr(v.driver)) return false
  if (!isNum(v.x) || !isNum(v.z) || !isNum(v.heading)) return false
  if (v.fadeAt !== null && !isNum(v.fadeAt)) return false
  return true
}

/** 還原 action 幀所需的連線狀態。 */
export interface DecodeContext {
  /** 房內短編號 → 玩家 id；對照不到回傳 undefined。 */
  playerIdOf(n: number): string | undefined
  /** 客戶端估計的伺服器現在時間（Unix 毫秒），用來還原 startedAt 的高位。 */
  serverNow(): number
}

/**
 * 一條連線的 DecodeContext：看過的每則伺服器訊息都交給 observe()。welcome 重建 n → id 對照並校正時鐘、
 * join 加入（同一玩家換了編號時移除舊的）、leave 移除、pong 校正時鐘。重連後的 welcome 會整批重建。
 */
export class FrameContext implements DecodeContext {
  private readonly ids = new Map<number, string>()
  private offset: number | null = null

  constructor(private readonly clock: () => number = () => performance.now()) {}

  playerIdOf(n: number): string | undefined {
    return this.ids.get(n)
  }

  serverNow(): number {
    return this.clock() + (this.offset ?? 0)
  }

  observe(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        this.ids.clear()
        for (const p of m.players) this.ids.set(p.n, p.id)
        this.offset = m.serverTime - this.clock()
        break
      case 'join':
        for (const [n, id] of this.ids) if (id === m.player.id) this.ids.delete(n)
        this.ids.set(m.player.n, m.player.id)
        break
      case 'leave':
        for (const [n, id] of this.ids) if (id === m.id) this.ids.delete(n)
        break
      case 'pong':
        this.offset = m.serverTime - this.clock()
        break
    }
  }
}

/** 解碼 action 幀並以 ctx 還原；格式不符、沒有 ctx、或對照不到 n（例如 leave 之後才到）都回傳 null。 */
function decodeActionMessage(raw: ArrayBuffer, ctx: DecodeContext | undefined): ServerMessage | null {
  const frame = decodeAction(raw)
  if (!frame || !ctx) return null
  const playerId = ctx.playerIdOf(frame.n)
  if (playerId === undefined) return null
  return { t: 'action', playerId, id: frame.id, startedAt: unwrapStartedAt(frame.startedAtLow, ctx.serverNow()) }
}

/**
 * 解析伺服器訊息。格式不符、過大或未知類型時回傳 null，呼叫端直接忽略，不讓壞資料進入遊戲狀態。
 * ArrayBuffer（WebSocket binaryType = 'arraybuffer'）是二進位幀（moves／sync／action／cars／balls）；字串是 JSON。
 * moves／sync／action／cars 只接受二進位幀，以 JSON 送來的視為無效（舊版格式）。action 幀需要 ctx 才能還原。
 */
export function decode(raw: unknown, ctx?: DecodeContext): ServerMessage | null {
  if (raw instanceof ArrayBuffer) {
    if (raw.byteLength > MAX_MESSAGE_BYTES || raw.byteLength === 0) return null
    const tag = new Uint8Array(raw)[0]
    switch (tag) {
      case FRAME_MOVES:
      case FRAME_SYNC:
        return decodeBatch(raw)
      case FRAME_ACTION:
        return decodeActionMessage(raw, ctx)
      case FRAME_CARS: {
        const decoded = decodeCars(raw)
        return decoded ? { t: 'cars', ack: decoded.ack, cars: decoded.cars } : null
      }
      case FRAME_BALLS: {
        // 還原時間需要 ctx（同 action 幀）
        const decoded = decodeBalls(raw)
        return decoded && ctx ? { t: 'balls', at: unwrapStartedAt(decoded.timeLow, ctx.serverNow()), balls: decoded.balls } : null
      }
      default:
        return null
    }
  }
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_BYTES) return null
  let m: unknown
  try {
    m = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObj(m)) return null
  switch (m.t) {
    case 'welcome':
      return isStr(m.selfId) &&
        isStr(m.room) &&
        isStr(m.resumeToken) &&
        isNum(m.serverTime) &&
        Array.isArray(m.players) &&
        m.players.every(isPlayer) &&
        (m.cars === undefined || (Array.isArray(m.cars) && m.cars.every(isCarSnapshot))) &&
        typeof m.auth === 'string' &&
        AUTH_KINDS.includes(m.auth)
        ? ({
            ...m,
            players: (m.players as PlayerSnapshot[]).map(clampPlayerMerit),
            cars: Array.isArray(m.cars) ? m.cars : [],
          } as ServerMessage)
        : null
    case 'join':
      return isPlayer(m.player) ? ({ ...m, player: clampPlayerMerit(m.player) } as ServerMessage) : null
    case 'leave':
      return isStr(m.id) ? (m as ServerMessage) : null
    case 'move':
      return isStr(m.id) && isNum(m.x) && isNum(m.z) && isNum(m.heading) && typeof m.moving === 'boolean'
        ? (m as ServerMessage)
        : null
    case 'ack':
      return isStr(m.reqId) && typeof m.ok === 'boolean' && (m.reason === undefined || isStr(m.reason))
        ? (m as ServerMessage)
        : null
    case 'zone':
      return isStr(m.id) && isStr(m.zone) && isNum(m.x) && isNum(m.z) && isNum(m.heading) ? (m as ServerMessage) : null
    case 'name':
      return isStr(m.id) && isStr(m.name) ? (m as ServerMessage) : null
    case 'pong':
      return isNum(m.ts) && isNum(m.serverTime) ? (m as ServerMessage) : null
    case 'chat':
      return isStr(m.id) && isStr(m.text) && isNum(m.at) ? (m as ServerMessage) : null
    case 'broom':
      return isStr(m.id) && typeof m.held === 'boolean' && (m.to === undefined || isStr(m.to)) ? (m as ServerMessage) : null
    case 'outfit':
      return isStr(m.id) && isOutfitWire(m.outfit) ? (m as ServerMessage) : null
    case 'title':
      return isStr(m.id) && (m.track === null ? m.tier === undefined : isTitle(m)) ? m as ServerMessage : null
    case 'titles': {
      if (!isObj(m.unlocked)) return null
      const unlocked: Record<string, number> = {}
      for (const [track, tier] of Object.entries(m.unlocked)) {
        if (!isTitleTrack(track)) continue
        if (!isTier(tier)) return null
        unlocked[track] = tier
      }
      return { t: 'titles', unlocked }
    }
    case 'merit': {
      const merit = clampMeritWire(m.merit)
      return isStr(m.id) && merit !== null ? ({ ...m, merit } as ServerMessage) : null
    }
    case 'error':
      return isStr(m.code) && isStr(m.message) ? (m as ServerMessage) : null
    case 'car':
      return isCarSnapshot(m) ? (m as unknown as ServerMessage) : null
    case 'carGone':
      return isCarId(m.c) ? (m as ServerMessage) : null
    case 'fair':
      return typeof m.open === 'boolean' ? (m as ServerMessage) : null
    case 'arena':
      return isArenaLayoutWire(m.layout) ? (m as ServerMessage) : null
    case 'match':
      return typeof m.on === 'boolean' &&
        isByte(m.layout) &&
        isScore(m.score) &&
        (m.endsAt === undefined || isNum(m.endsAt)) &&
        (m.winner === undefined || isByte(m.winner))
        ? (m as ServerMessage)
        : null
    case 'score':
      return isScore(m.score) &&
        isByte(m.side) &&
        m.side <= 1 &&
        (m.by === undefined || isStr(m.by)) &&
        (m.target === undefined || isStr(m.target)) &&
        isStr(m.reason)
        ? (m as ServerMessage)
        : null
    case 'team':
      return isStr(m.id) && isByte(m.team) ? (m as ServerMessage) : null
    case 'hold':
      return isStr(m.id) && isByte(m.item) ? (m as ServerMessage) : null
    case 'round':
      return (m.no === 1 || m.no === 2) &&
        (m.attack === 0 || m.attack === 1) &&
        (m.phase === 'countdown' || m.phase === 'live' || m.phase === 'waiting') &&
        isCount(m.at) &&
        (m.countdownEndsAt === null || isCount(m.countdownEndsAt)) &&
        isByte(m.hits) &&
        isByte(m.goal) &&
        isCount(m.elapsedMs) &&
        isPairOrNull(m.times) &&
        isPairOrNull(m.goals)
        ? (m as ServerMessage)
        : null
    case 'knock':
      return isStr(m.id) &&
        isNum(m.x) &&
        isNum(m.z) &&
        isNum(m.toX) &&
        isNum(m.toZ) &&
        isNum(m.at)
        ? (m as ServerMessage)
        : null
    default:
      return null
  }
}
