// 開發用 mock 遊戲伺服器：實作 src/game/net/protocol.ts 的協定草案，供 Rust 後端完成前測試前端。
// 不是正式伺服器，不做權限、持久化或容量設計。
// 與正式伺服器相同的行為：房內短編號 n、moves／sync／action 只送同場景（例外：庭院的 bell 送全房）、zone／join／leave 送全房、
// 功德 merit（hello 可帶、執行中以 merit 訊息回報，限速同 outfit、獨立計數；與目前相同不廣播、恢復時 hello 帶的值為準並補廣播）、
// 衣裝 outfit（hello 可帶、執行中以 outfit 訊息更換、斷線保留期內以 resumeToken 恢復並保留）、
// 切換場景後先廣播 zone 再對切換者送 sync、移動中超過 1 秒沒有位置就視為停止、
// 協定版本 4：moves／sync／action 以二進位幀送出（與前端共用 src/game/net/binaryFrame.ts 的編碼器），hello.v 不符時回 unsupported_version；
// hello.session → welcome.auth、rename → 對同房所有人（含本人、不分場景）廣播 name，名字清理規則與正式伺服器相同。
// 演武場比賽（docs/superpowers/specs/2026-11-29-arena-sports-00／01）：規則直接用 src/game/world/sports/match.ts 的 Match（與離線模式同一份）。
//   team：每位玩家 0 觀戰、1 龍、2 虎（snapshot 帶上）；上行 {t:'team', team} 只接受人在演武場、0～2 的整數、與目前不同（限速規則同 outfit、獨立計數），
//         對全房（含本人）廣播 {t:'team', id, team}；離開演武場或斷線（當下，不等保留期）時 team ≠ 0 就清成 0 並廣播。
//   match：上行 {t:'match', on} 只接受人在演武場、布林、與目前不同（與 outfit 共用額度）；on 以目前佈置開始（沒有規則的佈置丟棄），回傳的 match 全房廣播；
//         切換佈置前先結束比賽並廣播；on 時 welcome（含 resumeToken 恢復）之後緊接 arena 補送一則 match。
//   60 Hz 推進：tick 回傳的 match／score 全房廣播，球的二進位幀（0x05）只送給人在演武場的在線玩家。
//         規則看到的玩家＝人在演武場、在線或機器人、沒開車，依 n 排序；速度由最近兩筆位置推得（上限 4 m/s，停下或 300 ms 沒新位置為 0），
//         位置外插 min(距上一筆的時間, 150 ms)。
//   hold：每位玩家手上拿的東西（0 沒有、1 羽球拍、2 籃球；snapshot 帶上）。由規則回報（tick 回傳的 {t:'hold', id, item}，主機記到玩家身上並對全房廣播，不分場景）；
//         離開演武場、斷線（當下）、比賽從 on 變 off（按鈕、切換佈置、時間到、分出勝負、沒人，一律經 announceMatch）時 hold ≠ 0 就清成 0 並廣播，
//         順序先 match（off）再各個 hold 0。PlayerView.jumped：jump 動作被接受後 650 ms 內為 true。
//   羽球（佈置 2）：hit／grab 與足球同走運動動作那條路與限速桶。
//   排球（佈置 4）：只有 hit（沒有器材、沒有 hold），其餘同羽球；規則（volleyball.ts）由 Match 自動處理，主機沒有排球專屬的程式。
//   離開演武場、斷線時若比賽進行中，立刻強制推進一步規則（已不在場的人不在 players 裡，規則據此移除他的持拍），
//         避免在下一次 tick 之前又回來／重連時規則仍認為他拿著球拍而 hold 已被清成 0。
//   運動動作（SPORT_ACTIONS：kick／hit／shoot／grab）：data 只能缺少、空物件或只有有限數字的 dir（其他動作帶非空 data 一律 unsupported_data）；
//         另有限速（每秒 4 則、突發 4 則，被規則拒絕的也算）超過回 rate_limited；人不在演武場回 no_match；
//         其餘交給 Match.action，接受才 ack ok 並廣播動作，拒絕回 ack { ok:false, reason } 且不廣播。
//
// 開發用假登入（同一個埠的 HTTP，讓沒有真實 Google／LINE 憑證時也能在瀏覽器走完登入流程）——沒有任何安全性，不可用於正式環境：
//   GET /auth/providers            → {"providers":["google","line"]}（含 CORS）
//   GET /auth/<provider>/start?origin=<origin> → 302 回 <origin>/#session=mock.<provider>&provider=<provider>
//                                     （origin 只接受 http://localhost:* 與 http://127.0.0.1:*；?fail=cancelled|failed 模擬失敗）
//   hello.session 是 mock.google／mock.line 時 welcome.auth 回對應值，其他一律 guest（模擬權杖失效）。
//
// 用法：node scripts/mock-server.mjs [機器人數量=6] [埠=8080]（需 Node 22.18 以上，直接載入 .ts 的型別移除）
//   MOCK_ARENA_BOTS=<n>（預設 0）：另外在演武場放 n 個機器人，輪流分到龍隊與虎隊；平常閒晃，比賽中追球、面向對方球門時每 1～2 秒踢一腳；羽球時先到球拍架拿拍、回自己半場、球打得到時擊球、輪到自己隊發球時由最近的隊員發；排球時兩隊各站自己半場的分散站位、發球由離發球位最近的隊員、來球由最近的隊員接並打回對方半場；籃球時撿球、持球推進到離對方籃框 3～7.5 m 投籃（偶爾傳球）、對方持球就走過去抄。
//   羽球與排球的機器人約 20% 的來球漏接（不去接），回合大約 3～8 拍結束、才看得到計分；足球不受影響。
// 前端：在 web/.env.local 設定 VITE_WS_URL=ws://localhost:8080/ws
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import RAPIER from '@dimforge/rapier3d-compat'
import { createSimWorld } from '../src/game/vehicles/simCore.ts'
import { dequantizeDrive } from '../src/game/vehicles/drive.ts'
import { MIN_DIST, TOLERANCE, resolveMove, separate } from '../src/game/world/collide.ts'
import { OBSTACLES, TOOL_SHED_ENTRANCE } from '../src/game/world/layout.ts'
import { ZONES as zoneDefs } from '../src/game/world/zones.ts'
import { VEHICLES, knockLanding, sessionState } from '../src/game/world/vehicles.ts'
import { BELL_STATIONS, SOLIDS, TREE_SOLIDS, WORLD_BOUNDS } from '../src/game/world/layout.ts'
import { randomTempleName } from '../src/game/core/names.ts'
import { ACTION_CODES, MAX_CARS, MAX_MOVES_PER_MESSAGE, MAX_SHORT_ID, decodeBalls, encodeAction, encodeBatch, encodeCars } from '../src/game/net/binaryFrame.ts'
import { isTitleTrack, tierOf } from '../src/game/world/titles.ts'
import { isMerit } from '../src/game/world/merit.ts'
import { Match, SPORT_ACTIONS } from '../src/game/world/sports/match.ts'
import { BADMINTON, BASKETBALL, DODGEBALL, FOOTBALL, VOLLEYBALL } from '../src/game/world/courts.ts'
import { VOLLEYBALL_BALL } from '../src/game/world/sports/volleyball.ts'

const PROTOCOL_VERSION = 6 // 與 src/game/net/protocol.ts 一致
const PROVIDERS = ['google', 'line']
/** 改名頻率上限：與正式伺服器相同，約每 2 秒 1 次（超過的直接忽略）。 */
const RENAME_MIN_INTERVAL_MS = 2000

const BOTS = Number(process.argv[2] ?? 6)
const PORT = Number(process.argv[3] ?? 8080)
const ARENA_BOTS = Number(process.env.MOCK_ARENA_BOTS ?? 0)
if (!(BOTS >= 0 && ARENA_BOTS >= 0 && BOTS + ARENA_BOTS <= MAX_SHORT_ID)) {
  // 二進位幀的短編號只有 0～127，mock 只有一個房間，機器人與真人共用。
  console.error(`機器人數量須在 0～${MAX_SHORT_ID}`)
  process.exit(1)
}
// 動作允許清單＝二進位幀的動作編號對照表（binaryFrame.ts 的 ACTION_CODES，測試保證與 server/src/world.rs 的 ACTIONS 相同）
// chant_end：誦經中提前起身（客戶端送出，轉送給同場景的人）
const ACTIONS = ACTION_CODES
// 機器人只做該場景能做的動作（跪拜、誦經限殿內，敲鐘限庭院）；敲鐘會走到鐘亭站位，不會走到蒲團或香爐前，上香不會在香爐插香
const BOT_ACTIONS = { courtyard: ['bow', 'bell'], hall: ['bow', 'prostrate', 'chant'] }
// 機器人做這些動作時停留到動作結束再走（客戶端在動作期間不顯示走路）；誦經 24 秒、跪拜 8 秒
const BOT_HOLD_S = { chant: 25, prostrate: 9, bell: 4 }
// 機器人敲鐘時遵守與客戶端相同的「鐘聲未歇」：任何人敲鐘後 7 秒內不再敲（合力的一組算一聲，見 startBellCrew）
const BOT_BELL_GAP_MS = 7000
let lastBellAt = 0
const ZONES = ['courtyard', 'hall', 'arena']
// 機器人隨機走動的範圍（未避開障礙物，僅供測試）
const ROAM = {
  courtyard: { x: [-12, 12], z: [-3, 11] },
  hall: { x: [-6, 6], z: [-2.5, 7.5] },
  arena: { x: [-15, 15], z: [-9, 9] },
}
const pick = ([a, b]) => a + Math.random() * (b - a)
// 聊天（與正式伺服器相同的規則）：清理（空白壓縮、移除控制與雙向覆寫字元、截到 80 字元）、突發 3 則每 2 秒補 1 則、全房廣播含發話者。
// 這裡刻意不 import protocol.ts（它的相對匯入沒有副檔名，Node 直接載入會失敗），規則重寫一份，兩邊由測試與正式伺服器的固定資料對照。
const CHAT_MAX_CHARS = 80
// 看不見的格式字元：零寬（U+200B..U+200F）、雙向覆寫（U+202A..U+202E）與隔離（U+2066..U+2069）、BOM；聊天與名字共用。
const HIDDEN_FORMAT = /[​-‏‪-‮⁦-⁩﻿]/gu
const sanitizeChat = (text) =>
  Array.from(String(text).replace(HIDDEN_FORMAT, '').replace(/\s+/gu, ' ').replace(/\p{Cc}/gu, '').trim())
    .slice(0, CHAT_MAX_CHARS)
    .join('')
    .trim()
// 限速的 token bucket（突發 3 則、每 2 秒補 1 則）。分桶同 server/src/rate_limit.rs：outfit、title、match、fair、arena 共用 'outfit'，
// chat、team、merit 各自獨立；通過型別檢查的訊息不論有沒有作用都扣額度。
const takeToken = (p, key, refillMs = 2000) => {
  const t = now()
  const buckets = (p.buckets ??= {})
  const b = (buckets[key] ??= { tokens: 3, at: t })
  b.tokens = Math.min(3, b.tokens + (t - b.at) / refillMs)
  b.at = t
  if (b.tokens < 1) return false
  b.tokens -= 1
  return true
}
const takeChatToken = (p) => takeToken(p, 'chat')
// 衣裝：編號 0..OUTFIT_COUNT-1（與 src/game/net/protocol.ts 的 OUTFIT_COUNT 相同；這裡不能 import protocol.ts，見上）。
// 缺少或無效一律當作 0（hello），或丟棄（outfit 訊息）；與目前相同不廣播。
const OUTFIT_COUNT = 8
// 演武場佈置：編號 0..ARENA_LAYOUT_COUNT-1（與 protocol.ts 的 ARENA_LAYOUT_COUNT 相同，改時兩邊一起改，固定資料的 arenaLayoutCount 只鎖住 protocol.ts 與 Rust；這裡同樣不能 import protocol.ts）。
// 只接受在演武場的玩家送的、與目前不同的值；沒人時也保留，重啟歸零。
const ARENA_LAYOUT_COUNT = 6
let arenaLayout = 0
const validOutfit = (v) => Number.isInteger(v) && v >= 0 && v < OUTFIT_COUNT
// 功德：0..MERIT_MAX 的整數（上行嚴格驗證，同 world/merit.ts 的 isMerit）；hello 缺少或無效當作沒帶，merit 訊息無效則丟棄，與目前相同不廣播。
const validMerit = isMerit
const RESUME_GRACE_MS = 30_000
const broadcastChat = (from, raw) => {
  const text = sanitizeChat(raw)
  if (text) broadcast({ t: 'chat', id: from.id, text, at: now() })
}
const BOT_LINES = ['阿彌陀佛', '早安', '這裡好安靜', '鐘聲真好聽', '南無觀世音菩薩', '今天天氣真好', '來上炷香吧', '心靜自然涼']
/** 名字清理（與正式伺服器相同）：去控制字元與看不見的格式字元、trim、最多 16 個 Unicode 字元，空白變「訪客」。 */
const cleanName = (raw) => {
  const s = [...String(typeof raw === 'string' ? raw : '').replace(HIDDEN_FORMAT, '').replace(/\p{Cc}/gu, '').trim()]
    .slice(0, 16)
    .join('')
    .trim()
  return s || '訪客'
}
const authOf = (session) => (session === 'mock.google' ? 'google' : session === 'mock.line' ? 'line' : 'guest')
const isDevOrigin = (origin) => {
  try {
    const u = new URL(origin)
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && u.origin === origin
  } catch {
    return false
  }
}

// 開發用假登入的 HTTP 端點（與 WebSocket 共用同一個埠）
const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const cors = { 'Access-Control-Allow-Origin': '*' }
  if (req.method === 'GET' && url.pathname === '/auth/providers') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ providers: PROVIDERS }))
    return
  }
  const m = /^\/auth\/([a-z]+)\/start$/.exec(url.pathname)
  if (req.method === 'GET' && m && PROVIDERS.includes(m[1])) {
    const origin = url.searchParams.get('origin') ?? ''
    if (!isDevOrigin(origin)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('origin 只接受 http://localhost:* 或 http://127.0.0.1:*')
      return
    }
    const fail = url.searchParams.get('fail')
    const fragment = fail ? `auth_error=${fail === 'cancelled' ? 'cancelled' : 'failed'}` : `session=mock.${m[1]}&provider=${m[1]}`
    res.writeHead(302, { Location: `${origin}/#${fragment}`, 'Cache-Control': 'no-store' })
    res.end()
    return
  }
  res.writeHead(404, cors)
  res.end()
})
const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 16 * 1024 })
http.listen(PORT)
const STOP_WATCHDOG_MS = 1000
const players = new Map() // id -> { id, n, name, x, z, heading, zone, moving, lastPosAt, riding?, lastDriveSeq?, lastActiveDrive?, claimAt?, ws?, bot? }
const fastTitles = process.env.MOCK_TITLES === 'fast'

function award(p, track) {
  p.counts ??= {}
  const before = p.counts[track] ?? 0
  const count = Math.min(0xffffffff, before + 1)
  p.counts[track] = count
  const tier = tierOf(track, count, fastTitles)
  if (tier === tierOf(track, before, fastTitles)) return
  p.unlocked ??= {}
  p.unlocked[track] = tier
  if (p.ws) send(p.ws, { t: 'titles', unlocked: p.unlocked })
  if (!p.titleManual || p.title?.track === track) {
    p.title = { track, tier }
    broadcast({ t: 'title', id: p.id, ...p.title })
  }
}

function settleChant(p, t) {
  if (p.chantAt == null || t - p.chantAt < 24_000) return
  p.chantAt = null
  award(p, 'chant')
}

function sendTitles(me) {
  for (const p of players.values()) {
    if (p.title) send(me.ws, { t: 'title', id: p.id, ...p.title })
  }
  send(me.ws, { t: 'titles', unlocked: me.unlocked ?? {} })
}
const dirty = new Set() // 本 tick 有變動的玩家，tick 內合併成 moves
const r2 = (v) => Math.round(v * 100) / 100
const queueMove = (p, moving) => {
  p.moving = moving
  dirty.add(p)
}

// ---- 玩家之間的硬碰撞（與正式伺服器同一套規則，world/collide.ts）----
/** 驗證時取對方幾個 tick 之前的位置（補償插值與延遲）。 */
const VIEW_DELAY_TICKS = 2
const collides = (p) => p.riding == null && (p.ws || p.bot) && !(now() < p.knockedUntil) && players.get(p.id) === p
/** 庭院檢查邊界與障礙物；殿內只有 mock 不知道的擺設，這裡一律放行。 */
const validAt = (zone) => (x, z) =>
  zone !== 'courtyard' ||
  (x >= WORLD_BOUNDS.minX && x <= WORLD_BOUNDS.maxX && z >= WORLD_BOUNDS.minZ && z <= WORLD_BOUNDS.maxZ &&
    !OBSTACLES.some((o) => x > o.minX && x < o.maxX && z > o.minZ && z < o.maxZ))
const syncSelf = (p) => {
  if (p.ws) sendTuples(p.ws, 'sync', [tuple(p)])
}
/** 把 p 放到想去的位置並處理碰撞。past 為 true 時對方的位置取幾個 tick 之前的（驗證真人送來的位置）。 */
const moveWithCollision = (p, x, z, tolerance, past) => {
  const others = [...players.values()]
    .filter((o) => o !== p && o.zone === p.zone && collides(o))
    .map((o) => {
      const at = past && o.trail?.length ? o.trail[Math.min(VIEW_DELAY_TICKS, o.trail.length) - 1] : o
      return { n: o.n, x: at.x, z: at.z, ref: o, fromX: at.x, fromZ: at.z }
    })
  const r = resolveMove({ x, z }, { x: p.x, z: p.z }, others, tolerance, validAt(p.zone))
  const corrected = Math.hypot(r.x - x, r.z - z) > 0.05
  p.x = corrected ? r.x : x
  p.z = corrected ? r.z : z
  if (corrected) syncSelf(p)
  for (const m of r.moved) {
    const o = others.find((b) => b.n === m.n)
    // 推的是對方「現在」的位置：把位移量加上去，不合法就不動。位移是對歷史位置算的、會被好幾則訊息重複使用，
    // 所以只推到與 p 這次的位置分開（MIN_DIST）為止（與正式伺服器相同）
    const dx = m.x - o.fromX
    const dz = m.z - o.fromZ
    const need = MIN_DIST - Math.hypot(o.ref.x - p.x, o.ref.z - p.z)
    const len = Math.hypot(dx, dz)
    if (need <= 0 || len < 1e-9) continue
    const k = Math.min(1, need / len)
    const nx = o.ref.x + dx * k
    const nz = o.ref.z + dz * k
    if (!validAt(p.zone)(nx, nz)) continue
    o.ref.x = nx
    o.ref.z = nz
    dirty.add(o.ref)
    syncSelf(o.ref)
  }
}
const tuple = (p) => [p.n, r2(p.x), r2(p.z), r2(p.heading), p.moving ? 1 : 0]
let nextId = 1

await RAPIER.init()
const sim = createSimWorld(RAPIER, SOLIDS, WORLD_BOUNDS, VEHICLES, TREE_SOLIDS)
const pendingBump = new Map() // c -> { bump, force }，自上次廣播以來力最大的碰撞
const cars = new Map() // c -> { c, kind, driver, emptySince, fadeAt, lastInputAt, lastActiveDrive }

const carSnapshot = (c) => {
  const car = cars.get(c)
  if (!car) return null
  const st = sim.state(c)
  if (!st) return null
  return {
    c,
    kind: car.kind,
    driver: car.driver,
    x: r2(st.x),
    z: r2(st.z),
    heading: r2(st.heading),
    fadeAt: car.fadeAt,
  }
}

const carSnapshots = () => {
  const list = []
  for (const c of cars.keys()) {
    const s = carSnapshot(c)
    if (s) list.push(s)
  }
  return list
}

const bayIsFree = (bx, bz) => {
  for (const c of cars.keys()) {
    const st = sim.state(c)
    if (st && Math.hypot(st.x - bx, st.z - bz) < 1.2) {
      return false
    }
  }
  return true
}

// 廟會時段（與正式伺服器同規則）：關閉時拒絕領車與上車；MOCK_SESSION=always 強制一律開放。
// fair 訊息（暫時的功能）：任何玩家都能手動開關，之後不再依時鐘，直到重啟。
let fairOverride = null
const sessionOpen = () => fairOverride ?? (process.env.MOCK_SESSION === 'always' || sessionState(Date.now()).open)
// welcome 之後補送的 fair：手動狀態，或 MOCK_SESSION=always（前端不知道伺服器的設定，否則會依時鐘擋下領車）
const welcomeFair = () => fairOverride ?? (process.env.MOCK_SESSION === 'always' ? true : null)
const SESSION_CLOSED = { t: 'error', code: 'session_closed', message: 'The temple fair is closed' }

const claimCar = (p, kind) => {
  if (!sessionOpen()) return null
  if (p.zone !== 'courtyard' || (p.riding !== undefined && p.riding !== null)) return null
  const dx = p.x - VEHICLES.booth.counter.x
  const dz = p.z - VEHICLES.booth.counter.z
  if (Math.hypot(dx, dz) > VEHICLES.ride.boothRadius) return null
  if (p.claimAt && now() - p.claimAt < VEHICLES.ride.claimCooldownMs) return null
  // 車種由伺服器依權重隨機分配（玩家不能挑）；已達數量上限的車種不參與抽選。
  if (kind === undefined || kind === null) {
    const stock = VEHICLES.kinds.map((k, i) => {
      let n = 0
      for (const car of cars.values()) if (car.kind === i) n++
      return n < k.count ? (k.weight ?? 1) : 0
    })
    let roll = Math.random() * stock.reduce((a, b) => a + b, 0)
    kind = stock.findIndex((w) => w > 0 && (roll -= w) < 0)
  }
  if (kind < 0 || kind >= VEHICLES.kinds.length) return null
  let count = 0
  for (const car of cars.values()) if (car.kind === kind) count++
  if (count >= VEHICLES.kinds[kind].count) return null

  const bay = VEHICLES.booth.bays.find((b) => bayIsFree(b.x, b.z))
  if (!bay) return null

  let c = -1
  for (let i = 0; i < MAX_CARS; i++) {
    if (!cars.has(i)) {
      c = i
      break
    }
  }
  if (c < 0) return null

  sim.spawn(c, bay.x, bay.z, bay.heading)
  sim.setOccupied(c, true)
  cars.set(c, {
    c,
    kind,
    driver: p.id,
    emptySince: null,
    fadeAt: null,
    lastInputAt: now(),
    lastActiveDrive: now(),
  })

  p.riding = c
  p.claimAt = now()
  p.lastDriveSeq = 0
  p.lastActiveDrive = now()
  p.moving = false
  dirty.delete(p)
  p.x = bay.x
  p.z = bay.z
  p.heading = bay.heading

  broadcast({
    t: 'car',
    c,
    kind,
    driver: p.id,
    x: bay.x,
    z: bay.z,
    heading: bay.heading,
    fadeAt: null,
  })
  return c
}

function distanceToCar(car, px, pz) {
  const dx = px - car.x
  const dz = pz - car.z
  const cos = Math.cos(car.heading)
  const sin = Math.sin(car.heading)
  const lx = dx * cos - dz * sin
  const lz = dx * sin + dz * cos
  const hw = VEHICLES.car.halfWidth
  const hl = VEHICLES.car.halfLength
  const qx = Math.max(0, Math.abs(lx) - hw)
  const qz = Math.max(0, Math.abs(lz) - hl)
  return Math.hypot(qx, qz)
}

function knockPlayer(p, dx, dz, distance, t) {
  const landing = knockLanding(zoneDefs[p.zone], p.x, p.z, dx, dz, distance)
  const toX = Math.round(landing.x * 100) / 100
  const toZ = Math.round(landing.z * 100) / 100
  const msg = { t: 'knock', id: p.id, x: p.x, z: p.z, toX, toZ, at: t }
  settleChant(p, t)
  p.chantAt = null
  p.knockedUntil = t + VEHICLES.knock.flightMs + VEHICLES.knock.recoverMs
  p.immuneUntil = p.knockedUntil + VEHICLES.knock.immuneMs
  Object.assign(p, { x: toX, z: toZ, moving: false, trail: [] })
  resetVel(p)
  dirty.delete(p)
  for (const viewer of players.values()) if (viewer.ws && viewer.zone === p.zone) send(viewer.ws, msg)
}

function kickForward(from, t) {
  let target, nearest = Infinity
  for (const p of players.values()) {
    if (p === from || p.zone !== from.zone || !collides(p) || t < p.immuneUntil) continue
    const dx = p.x - from.x, dz = p.z - from.z
    const d = Math.hypot(dx, dz)
    if (d < 0.001 || d > 1.5 || d > nearest || (d === nearest && p.n > target.n)) continue
    if (dx * Math.sin(from.heading) + dz * Math.cos(from.heading) < d * Math.SQRT1_2) continue
    const end = knockLanding(zoneDefs[from.zone], from.x, from.z, dx / d, dz / d, d)
    if (Math.hypot(end.x - p.x, end.z - p.z) > 0.001) continue
    nearest = d
    target = p
  }
  if (target) {
    knockPlayer(target, (target.x - from.x) / nearest, (target.z - from.z) / nearest, 1.5, t)
    award(from, 'kicker')
  }
}

const mountCar = (p, c) => {
  if (!sessionOpen()) return false
  if (p.zone !== 'courtyard' || (p.riding !== undefined && p.riding !== null)) return false
  const car = cars.get(c)
  if (!car || car.driver) return false
  const st = sim.state(c)
  if (!st) return false
  const dist = distanceToCar(st, p.x, p.z)
  if (dist > VEHICLES.ride.mountRadius) return false

  sim.setOccupied(c, true)
  car.driver = p.id
  car.emptySince = null
  car.fadeAt = null
  car.lastInputAt = now()
  car.lastActiveDrive = now()

  p.riding = c
  p.lastActiveDrive = now()
  p.moving = false
  dirty.delete(p)
  p.x = st.x
  p.z = st.z
  p.heading = st.heading

  broadcast({
    t: 'car',
    c,
    kind: car.kind,
    driver: p.id,
    x: st.x,
    z: st.z,
    heading: st.heading,
    fadeAt: null,
  })
  return true
}

const dismountPlayer = (p) => {
  const c = p.riding
  if (c === null || c === undefined) return
  p.riding = null

  const st = sim.state(c)
  const cx = st ? st.x : p.x
  const cz = st ? st.z : p.z
  const ch = st ? st.heading : p.heading

  const offset = VEHICLES.ride.dismountOffset
  const candidates = [
    { x: cx - offset * Math.cos(ch), z: cz + offset * Math.sin(ch) },
    { x: cx + offset * Math.cos(ch), z: cz - offset * Math.sin(ch) },
    { x: cx - offset * Math.sin(ch), z: cz - offset * Math.cos(ch) },
  ]
  let landing = { x: cx, z: cz }
  for (const cand of candidates) {
    if (
      cand.x >= WORLD_BOUNDS.minX &&
      cand.x <= WORLD_BOUNDS.maxX &&
      cand.z >= WORLD_BOUNDS.minZ &&
      cand.z <= WORLD_BOUNDS.maxZ &&
      SOLIDS.every((s) => cand.x < s.minX || cand.x > s.maxX || cand.z < s.minZ || cand.z > s.maxZ)
    ) {
      landing = cand
      break
    }
  }

  p.x = landing.x
  p.z = landing.z
  p.heading = ch
  queueMove(p, false)

  if (p.ws && p.ws.readyState === 1) {
    sendTuples(p.ws, 'sync', [tuple(p)])
  }

  sim.setOccupied(c, false)
  sim.setInput(c, { dir: 0, mag: 0 })

  const car = cars.get(c)
  const fadeAt = now() + VEHICLES.fade.idleMs
  if (car) {
    car.driver = null
    car.emptySince = now()
    car.fadeAt = fadeAt
  }

  broadcast({
    t: 'car',
    c,
    kind: car ? car.kind : 0,
    driver: null,
    x: cx,
    z: cz,
    heading: ch,
    fadeAt,
  })
}

// 時段結束：所有騎士下車，所有車立刻開始淡出（fadeMs 後移除；emptySince 往前推，讓既有的移除邏輯剛好在那時生效）。
const closeSession = () => {
  for (const p of players.values()) dismountPlayer(p)
  const t = now()
  for (const car of cars.values()) {
    if (car.fadeAt === null || car.fadeAt > t) {
      car.fadeAt = t
      car.emptySince = t - VEHICLES.fade.idleMs
    }
    const st = sim.state(car.c)
    if (st) broadcast({ t: 'car', c: car.c, kind: car.kind, driver: null, x: st.x, z: st.z, heading: st.heading, fadeAt: car.fadeAt })
  }
}
let sessionWasOpen = sessionOpen()
const inBoothZone = (p) => {
  const z = VEHICLES.booth.zone
  return p.x >= z.minX && p.x <= z.maxX && p.z >= z.minZ && p.z <= z.maxZ
}

// 物理世界模擬循環：30Hz。計時器的實際間隔不準（Windows 上常是 40 多毫秒），所以依經過的時間補步，
// 否則模擬會比真實時間慢，前端預測就一直被拉回來。每 2 步廣播一次 cars（15 Hz）。
const STEP_MS = 1000 / VEHICLES.physics.hz
let physicsAt = Date.now()
let physicsSteps = 0
const physicsStep = () => {
  const t = now()
  const open = sessionOpen()
  if (sessionWasOpen && !open) closeSession()
  sessionWasOpen = open
  for (const car of cars.values()) {
    if (car.driver && t - car.lastInputAt > VEHICLES.physics.inputTimeoutMs) {
      sim.setInput(car.c, { dir: 0, mag: 0 })
    }
  }
  for (const p of players.values()) {
    if (p.riding !== null && p.riding !== undefined) {
      const car = cars.get(p.riding)
      if (car && t - car.lastActiveDrive > VEHICLES.ride.idleDismountMs) {
        dismountPlayer(p)
      }
    }
  }
  for (const p of players.values()) {
    if (p.riding !== null && p.riding !== undefined) {
      const st = sim.state(p.riding)
      if (st) {
        p.x = st.x
        p.z = st.z
        p.heading = st.heading
        p.moving = false
      }
    }
  }
  // 廣播（15 Hz）比物理步（30 Hz）稀疏：把每步的碰撞累積成「這個廣播間隔內力最大者」，廣播後清除
  for (const b of sim.step()) {
    const prev = pendingBump.get(b.c)
    if (!prev || b.force > prev.force) pendingBump.set(b.c, { bump: b.bump, force: b.force })
  }

  // 撞飛檢測：在庭院且未騎乘的玩家若被高速車輛撞擊
  for (const car of cars.values()) {
    const st = sim.state(car.c)
    if (!st) continue
    const speed = Math.hypot(st.vx ?? 0, st.vz ?? 0)
    if (car.driver == null || speed < VEHICLES.knock.minSpeed) continue
    const dirX = (st.vx ?? 0) / speed
    const dirZ = (st.vz ?? 0) / speed

    for (const pl of players.values()) {
      if (pl.zone !== 'courtyard' || (pl.riding !== null && pl.riding !== undefined)) continue
      if (!collides(pl) || t < pl.immuneUntil) continue
      if (inBoothZone(pl)) continue
      if (distanceToCar(st, pl.x, pl.z) <= VEHICLES.knock.hitRadius) {
        if (t < pl.flashAt + 600) {
          if (!pl.dodged.has(car.c)) {
            pl.dodged.add(car.c)
            award(pl, 'dodge')
          }
          continue
        }
        const dist = Math.min(
          VEHICLES.knock.maxDistance,
          Math.max(VEHICLES.knock.minDistance, speed * VEHICLES.knock.distancePerSpeed),
        )
        knockPlayer(pl, dirX, dirZ, dist, t)
        award(pl, 'pin')
        award(players.get(car.driver), 'driver')
      }
    }
  }

  const maxEmpty = VEHICLES.fade.idleMs + VEHICLES.fade.fadeMs
  for (const [c, car] of cars.entries()) {
    if (!car.driver && car.emptySince && t - car.emptySince >= maxEmpty) {
      sim.remove(c)
      cars.delete(c)
      broadcast({ t: 'carGone', c })
    }
  }
  if (++physicsSteps % VEHICLES.physics.broadcastEverySteps === 0) broadcastCars()
}
const broadcastCars = () => {
  const allCars = sim.cars()
  const wireCars = allCars.map((s) => ({ ...s, bump: pendingBump.get(s.c)?.bump ?? 0 }))
  pendingBump.clear()
  if (!allCars.length) return
  for (const to of players.values()) {
    if (to.ws && to.ws.readyState === 1 && to.zone === 'courtyard') {
      const frame = encodeCars(to.lastDriveSeq ?? 0, wireCars)
      if (frame) to.ws.send(frame)
    }
  }
}
setInterval(() => {
  const t = now()
  let steps = Math.floor((t - physicsAt) / STEP_MS)
  if (steps > VEHICLES.physics.maxCatchUpSteps) {
    steps = VEHICLES.physics.maxCatchUpSteps
    physicsAt = t
  } else {
    physicsAt += steps * STEP_MS
  }
  for (let i = 0; i < steps; i++) physicsStep()
}, 10)
/** 房內短編號：取目前未使用的最小值，玩家離開後回收。超過 MAX_SHORT_ID（二進位幀只有 7 位元）時回傳 null。 */
const allocN = () => {
  const used = new Set([...players.values()].map((p) => p.n))
  let n = 0
  while (used.has(n)) n++
  return n <= MAX_SHORT_ID ? n : null
}

const now = () => Date.now()
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg))
/** 送給同房所有人（zone／join／leave）。 */
const broadcast = (msg, exceptId) => {
  for (const p of players.values()) if (p.ws && p.id !== exceptId) send(p.ws, msg)
}
/** 動作廣播（二進位幀）：只送給同場景的其他玩家；例外是庭院的敲鐘（bell），全寺都聽得見，送給同房所有其他玩家。 */
const broadcastAction = (from, id) => {
  const frame = encodeAction({ n: from.n, id, startedAt: now() })
  if (!frame) return
  const t = now()
  settleChant(from, t)
  from.chantAt = id === 'chant' ? t : null
  if (id === 'bear_shake') award(from, 'bear')
  if (id === 'bell' || id === 'struck') award(from, id)
  const wholeRoom = id === 'bell' && from.zone === 'courtyard'
  for (const p of players.values()) {
    if (p.ws && (wholeRoom || p.zone === from.zone) && p !== from && p.ws.readyState === 1) p.ws.send(frame)
  }
}
/** 把 tuple 陣列依上限拆成多則二進位幀送出（sync 即使是空的也要送）。 */
const sendTuples = (ws, t, list) => {
  for (let i = 0; i === 0 || i < list.length; i += MAX_MOVES_PER_MESSAGE) {
    const frame = encodeBatch({ t, m: list.slice(i, i + MAX_MOVES_PER_MESSAGE) })
    if (frame && ws.readyState === 1) ws.send(frame)
  }
}
const snapshot = (p) => ({ id: p.id, n: p.n, name: p.name, x: p.x, z: p.z, heading: p.heading, zone: p.zone, outfit: p.outfit, title: p.title ?? undefined, merit: p.merit ?? 0, broom: p.broom || undefined, team: p.team ?? 0, hold: p.hold ?? 0 })
// welcome 的快照不帶功德（與正式伺服器相同，整房快照要放進 16 KB）；之後逐人補送 merit > 0 的玩家（含自己）。
const welcomeSnapshot = (p) => {
  const { merit: _merit, title: _title, ...rest } = snapshot(p)
  return rest
}
const sendMerits = (ws) => {
  for (const p of players.values()) if ((p.merit ?? 0) > 0) send(ws, { t: 'merit', id: p.id, merit: p.merit })
}

// ---- 演武場比賽 ----
const match = new Match()
/** 速度的上限（m/s）：走路是 3.2，留一點餘裕給網路抖動。 */
const MAX_VIEW_SPEED = 4
/** 這麼久沒有新位置就當作停下（秒）。 */
const VEL_STALE_S = 0.3
/** 位置外插的上限（秒）：位置更新約 10 Hz，不外插的話球會被一跳一跳地推。 */
const VIEW_LEAD_S = 0.15
/** 每次位置更新（move／stop，機器人每步）呼叫：以這一筆與上一筆推得速度。 */
const trackVel = (p, stopped) => {
  const t = now()
  const dt = p.velAt ? (t - p.velAt) / 1000 : Infinity
  if (stopped || dt > VEL_STALE_S) {
    p.vx = p.vz = 0
  } else if (dt >= 0.02) {
    // 小於 20 ms 沿用上一次的速度，免得除以很小的數
    let vx = (p.x - p.velX) / dt
    let vz = (p.z - p.velZ) / dt
    const s = Math.hypot(vx, vz)
    if (s > MAX_VIEW_SPEED) {
      vx *= MAX_VIEW_SPEED / s
      vz *= MAX_VIEW_SPEED / s
    }
    p.vx = vx
    p.vz = vz
  }
  p.velX = p.x
  p.velZ = p.z
  p.velAt = t
}
const resetVel = (p) => {
  p.vx = p.vz = 0
  p.velAt = 0
}
/** jump 動作的長度（毫秒，同前端 modules/jump.ts）：這段時間內擊球上限放寬。 */
const JUMP_MS = 650
/** 規則看到的這位玩家（PlayerView）。 */
const viewOf = (p, t) => {
  const age = p.velAt ? Math.max(0, (t - p.velAt) / 1000) : Infinity
  const vx = age <= VEL_STALE_S ? (p.vx ?? 0) : 0
  const vz = age <= VEL_STALE_S ? (p.vz ?? 0) : 0
  const lead = Math.min(age, VIEW_LEAD_S)
  return { id: p.id, n: p.n, x: p.x + vx * lead, z: p.z + vz * lead, vx, vz, team: p.team ?? 0, jumped: t - (p.jumpAt ?? -Infinity) <= JUMP_MS }
}
const inMatchView = (p) => p.zone === 'arena' && (p.ws || p.bot) && players.get(p.id) === p && (p.riding === null || p.riding === undefined)
const matchViews = (t) => [...players.values()].filter(inMatchView).sort((a, b) => a.n - b.n).map((p) => viewOf(p, t))
/** 離開演武場、斷線時清掉隊伍。 */
const clearTeam = (p) => {
  if (!p.team) return
  p.team = 0
  broadcast({ t: 'team', id: p.id, team: 0 })
}
/** 手上的東西改變就廣播（相同值不重複）。 */
const setHold = (p, item) => {
  if ((p.hold ?? 0) === item) return
  p.hold = item
  broadcast({ t: 'hold', id: p.id, item })
}
/** 離開演武場、斷線、比賽結束時清掉 hold。 */
const clearHold = (p) => setHold(p, 0)
/** welcome 之後接在 match 後面補送 round（沒有輪流進攻的運動時為 null，不送；時鐘同 runMatchTick）。 */
const sendRound = (ws) => {
  const r = match.roundMessage(Date.now())
  if (r) send(ws, r)
}
/** 廣播 match 訊息；比賽變成 off 時（所有結束的路徑都經過這裡）接著清掉所有人的 hold。 */
const announceMatch = (msg) => {
  broadcast(msg)
  if (!msg.on) for (const p of players.values()) clearHold(p)
}
/** 運動動作的限速：突發 4 則、每秒補 4 則（與 takeToken 分開，參數不同）。 */
const takeSportToken = (p) => {
  const t = now()
  const b = (p.sportBucket ??= { tokens: 4, at: t })
  b.tokens = Math.min(4, b.tokens + ((t - b.at) / 1000) * 4)
  b.at = t
  if (b.tokens < 1) return false
  b.tokens -= 1
  return true
}
/** action 的 data：缺少、空物件，或運動動作只帶一個有限數字的 dir（同正式伺服器與固定資料 actionData）。 */
const actionDataOk = (id, data) => {
  if (data === undefined || data === null) return true
  if (typeof data !== 'object' || Array.isArray(data)) return false
  const keys = Object.keys(data)
  if (!keys.length) return true
  return SPORT_ACTIONS.includes(id) && keys.length === 1 && keys[0] === 'dir' && Number.isFinite(data.dir)
}
/** 運動動作：接受回傳 null（並廣播動作），拒絕回傳原因。 */
const sportAction = (p, id, dir) => {
  if (p.zone !== 'arena') return 'no_match'
  const reason = match.action(viewOf(p, now()), id, dir)
  if (reason === null) broadcastAction(p, id)
  return reason
}
/** 推進比賽並廣播結果；extraMs 用來強制多推一步（離場時讓規則立刻看到玩家已不在場）。 */
const runMatchTick = (extraMs = 0) => {
  if (!match.on) return
  const t = Date.now() + extraMs
  const arenaOnline = [...players.values()].filter((p) => p.ws && p.zone === 'arena').length
  const { msgs, sendBalls } = match.tick(t, matchViews(t), arenaOnline)
  for (const msg of msgs) {
    if (msg.t === 'score' && msg.reason === 'goal' && msg.by) {
      const p = players.get(msg.by)
      if (p) award(p, p.foot ??= Math.random() < 0.5 ? 'goal_left' : 'goal_right')
    }
    if (msg.t === 'match') announceMatch(msg)
    else if (msg.t === 'hold') {
      // 規則回報的 hold 晚一步才到：玩家已離開演武場或離線就不套用（離開時已清掉）
      const p = players.get(msg.id)
      if (p && (p.zone === 'arena' || msg.item === 0)) setHold(p, msg.item)
    } else broadcast(msg)
  }
  if (!sendBalls) return
  const frame = match.frame(t)
  if (!frame) return
  for (const p of players.values()) if (p.ws && p.ws.readyState === 1 && p.zone === 'arena') p.ws.send(frame)
}
setInterval(runMatchTick, 16)
/** 比賽中有人離場（已不在 matchViews）：多推一步，規則濾掉他的持拍。 */
const syncMatchAfterLeave = () => runMatchTick(20)

/** ROAM 範圍內的合法出生點（ROAM 涵蓋香爐、石燈籠等障礙物，出生在裡面會永遠走不出來）。 */
const spawnAt = (zone) => {
  for (;;) {
    const x = pick(ROAM[zone].x)
    const z = pick(ROAM[zone].z)
    if (validAt(zone)(x, z)) return { x, z }
  }
}

// 機器人：在廣場上隨機走動，偶爾做動作；每 4 個庭院機器人有 1 個會去檔口領車。
for (let i = 0; i < BOTS; i++) {
  const id = `bot-${i}`
  const zone = i % 3 === 2 ? 'hall' : 'courtyard'
  players.set(id, {
    id,
    n: allocN(),
    moving: false,
    lastPosAt: 0,
    name: randomTempleName(),
    ...spawnAt(zone),
    heading: 0,
    zone,
    outfit: Math.floor(Math.random() * OUTFIT_COUNT),
    riding: null,
    bot: {
      tx: 0,
      tz: 0,
      wait: Math.random() * 3,
      chatIn: 5 + Math.random() * 40,
      canDrive: zone === 'courtyard' && i % 4 === 0,
      driveTime: 0,
      driveDir: 0,
      steerIn: 0,
      nextClaimAt: now() + 2000 + Math.random() * 6000,
    },
  })
}

// 演武場機器人（MOCK_ARENA_BOTS）：輪流分到龍隊（1）與虎隊（2），不敲鐘、不領車，只閒晃與踢球（見 arenaBotStep）
for (let i = 0; i < ARENA_BOTS; i++) {
  const id = `arena-bot-${i}`
  players.set(id, {
    id,
    n: allocN(),
    moving: false,
    lastPosAt: 0,
    name: randomTempleName(),
    ...spawnAt('arena'),
    heading: 0,
    zone: 'arena',
    outfit: Math.floor(Math.random() * OUTFIT_COUNT),
    riding: null,
    team: (i % 2) + 1,
    bot: { arena: true, tx: 0, tz: 0, wait: Math.random() * 3, chatIn: 5 + Math.random() * 40, kickAt: 0 },
  })
}
const ARENA_BOT_SPEED = 3
/** 走到離球這麼近、而且面向大致朝對方球門（兩側各 45° 內）才踢。 */
const BOT_KICK_DIST = 1
const BOT_AIM_COS = Math.SQRT1_2
/** 機器人漏接的機率：每一球輪到某個機器人去接時抽一次（羽球與排球）。 */
const BOT_MISS_P = 0.2
/** 這一球（incoming）要不要漏接：每一球只抽一次，球不再朝向自己時重置；發球（凍結）不漏。 */
const rollMiss = (b, incoming, frozen) => {
  if (!incoming) {
    b.rolled = false
    return false
  }
  if (frozen) return false
  if (!b.rolled) {
    b.rolled = true
    b.miss = Math.random() < BOT_MISS_P
  }
  return b.miss
}
/** 排球各隊員的站位（自己半場的 x 方向為正，依隊內順序取）。 */
const VB_HOMES = [
  { x: 3, z: -2.5 },
  { x: 3, z: 2.5 },
  { x: 6, z: 0 },
  { x: 6, z: -3.5 },
  { x: 6, z: 3.5 },
]
/** 演武場機器人的一步（10 Hz）。龍隊攻 −x 的球門、虎隊攻 +x 的球門。 */
let bbOnAt = 0
const arenaBotStep = (p, dt) => {
  if (!match.on) bbOnAt = 0
  else bbOnAt ||= now()
  const b = p.bot
  const frame = match.on ? match.frame(now()) : null
  const ball = frame ? decodeBalls(frame)?.balls[0] : null
  let tx = b.tx
  let tz = b.tz
  let speed = 2.2
  if (ball && match.layout === 2) {
    // 羽球
    speed = ARENA_BOT_SPEED
    const s = p.team === 1 ? 1 : -1 // 自己半場的 x 方向
    const home = { x: s * 3.5, z: ((p.n % 3) - 1) * 1.5 }
    tx = home.x
    tz = home.z
    if (p.hold !== 1) {
      const rack = BADMINTON.racks.reduce((r, c) => (Math.hypot(c.x - p.x, c.z - p.z) < Math.hypot(r.x - p.x, r.z - p.z) ? c : r))
      tx = rack.x
      tz = rack.z
      if (Math.hypot(rack.x - p.x, rack.z - p.z) < 1.2 && now() >= b.kickAt) {
        b.kickAt = now() + 500
        sportAction(p, 'grab', 0)
      }
    } else {
      // 隊友之中離球最近、而且手上有拍的才負責（同隊連擊會犯規）
      const mine = [...players.values()].filter((o) => inMatchView(o) && o.team === p.team && o.hold === 1)
      const dist = (o) => Math.hypot(o.x - ball.x, o.z - ball.z)
      const chaser = mine.every((o) => o === p || dist(p) < dist(o) || (dist(p) === dist(o) && p.n < o.n))
      // 自己這隊剛打出去的球（飛離自己半場）不能再打，否則同隊連擊犯規
      const onMySide = ball.x * s > 0 && (ball.frozen || ball.vx * s >= 0)
      if (chaser && onMySide && !rollMiss(b, true, ball.frozen)) {
        tx = Math.max(0.5, Math.min(6.5, Math.abs(ball.x + ball.vx * 0.2))) * s
        tz = Math.max(-3, Math.min(3, ball.z + ball.vz * 0.2))
        if (ball.frozen) {
          tx = ball.x
          tz = ball.z
        }
        const bl = Math.hypot(ball.x - p.x, ball.z - p.z)
        // 多半等球落到腰高以下再挑（長拍數），偶爾在高處殺球（hitY 每次擊球後重抽）
        b.hitY ??= Math.random() < 0.25 ? 2.6 : 0.95
        if (bl < 1.4 && ball.y > 0.15 && (ball.frozen || ball.y < b.hitY) && now() >= b.kickAt) {
          b.kickAt = now() + 400 + Math.random() * 400
          b.hitY = Math.random() < 0.25 ? 2.6 : 0.95
          p.heading = Math.atan2(ball.x - p.x, ball.z - p.z)
          sportAction(p, 'hit', Math.atan2(-s * 6, -ball.z * 0.5 + (Math.random() - 0.5) * 3))
        }
      } else if (!(chaser && onMySide)) rollMiss(b, false, false)
    }
  } else if (ball && match.layout === 3) {
    // 籃球：撿球（grab）、持球推進、在 3～7.5 m 內投籃（shoot）、偶爾傳球；對方持球就去抄。龍隊（1）攻 −x 的籃框、虎隊攻 +x
    speed = ARENA_BOT_SPEED
    const s = p.team === 1 ? -1 : 1
    const hoopX = s * BASKETBALL.hoopX
    const ready = now() >= b.kickAt
    const holder = [...players.values()].find((o) => inMatchView(o) && o.hold === 2)
    if (p.hold === 2) {
      b.heldAt ??= now()
      b.shootD ??= 3 + Math.random() * 4.5
      b.passAfter ??= Math.random() < 0.25 ? 2 + Math.random() * 3 : Infinity
      const held = (now() - b.heldAt) / 1000
      const mate = [...players.values()].find((o) => o !== p && inMatchView(o) && o.team === p.team)
      tx = hoopX
      tz = 0
      if (ready && mate && held > b.passAfter) {
        b.kickAt = now() + 800
        sportAction(p, 'shoot', Math.atan2(mate.x - p.x, mate.z - p.z))
        b.heldAt = b.shootD = b.passAfter = undefined
      } else if (ready && (Math.hypot(hoopX - p.x, p.z) <= b.shootD || held > 7)) {
        b.kickAt = now() + 800
        sportAction(p, 'shoot', Math.atan2(hoopX - p.x, -p.z))
        b.heldAt = b.shootD = b.passAfter = undefined
      }
    } else {
      b.heldAt = b.shootD = b.passAfter = undefined
      if (!holder) {
        tx = ball.x
        tz = ball.z
        // 開球後 8 秒內只有龍隊撿得起中圈的球
        const canGrab = p.team === 1 || now() - bbOnAt > 8500
        if (canGrab && ready && Math.hypot(tx - p.x, tz - p.z) < 1) {
          b.kickAt = now() + 500
          sportAction(p, 'grab', 0)
        }
      } else if (holder.team !== p.team) {
        tx = holder.x
        tz = holder.z
        if (ready && Math.hypot(tx - p.x, tz - p.z) < 0.9) {
          b.kickAt = now() + 1500 + Math.random() * 1500
          sportAction(p, 'grab', 0)
        }
      } else {
        tx = s * 5
        tz = ((p.n % 3) - 1) * 3
      }
    }
  } else if (ball && match.layout === 4) {
    // 排球：沒有器材。龍隊（1）在 +x 半場、虎隊在 −x 半場
    speed = ARENA_BOT_SPEED
    const s = p.team === 1 ? 1 : -1
    const mine = [...players.values()].filter((o) => inMatchView(o) && o.team === p.team)
    const rank = mine.findIndex((o) => o === p)
    const home = VB_HOMES[(rank < 0 ? 0 : rank) % VB_HOMES.length]
    tx = home.x * s
    tz = home.z
    const dist = (o) => Math.hypot(o.x - ball.x, o.z - ball.z)
    // 離球最近的隊員負責（同距離取 n 小的）
    const chaser = mine.every((o) => o === p || dist(p) < dist(o) || (dist(p) === dist(o) && p.n < o.n))
    const serving = ball.frozen && (ball.x > 0) === (s > 0)
    // 自己這隊剛打出去的球（飛離自己半場）不能再打
    const onMySide = ball.x * s > 0 && (ball.frozen || ball.vx * s >= 0)
    const bl = Math.hypot(ball.x - p.x, ball.z - p.z)
    const ready = now() >= b.kickAt
    if (chaser && onMySide && !rollMiss(b, !ball.frozen, ball.frozen) && (serving || !ball.frozen)) {
      if (ball.frozen) {
        tx = ball.x
        tz = ball.z
      } else {
        // 預測球落到腰高時的位置（不計阻力，打折一點），站在自己半場內
        const g = VOLLEYBALL_BALL.gravity
        const t = ball.y > 1 ? (ball.vy + Math.sqrt(ball.vy * ball.vy + 2 * g * (ball.y - 1))) / g : 0
        tx = Math.max(0.8, Math.min(8.5, Math.abs(ball.x + ball.vx * t * 0.85))) * s
        tz = Math.max(-4, Math.min(4, ball.z + ball.vz * t * 0.85))
        if (bl < 2) {
          tx = ball.x
          tz = ball.z
        }
      }
      const reachable = ball.frozen ? bl < 1 : bl < 1.2 && ball.y >= 0.25 && ball.y <= 1.8
      if (reachable && ready) {
        b.kickAt = now() + 500 + Math.random() * 400
        p.heading = Math.atan2(-s, 0)
        sportAction(p, 'hit', Math.atan2(-s * 6, (Math.random() - 0.5) * 4 - ball.z * 0.3))
      }
    } else if (!(chaser && onMySide)) rollMiss(b, false, false)
  } else if (ball && match.layout === 5) {
    // 躲避球：進攻方撿球、退到內場外 1.5～2.5 m 再丟向最近的防守者；防守方留在內場內閒晃並躲球
    speed = ARENA_BOT_SPEED
    const L = DODGEBALL.halfLength
    const W = DODGEBALL.halfWidth
    const inner = (x, z) => Math.abs(x) <= L && Math.abs(z) <= W
    const rm = match.roundMessage(now())
    const list = decodeBalls(frame)?.balls ?? []
    if (rm && p.team - 1 === rm.attack) {
      const sx = p.x < 0 ? -1 : 1
      const edgeX = sx * (L + 1.5 + (p.n % 3) * 0.5)
      if (p.hold === 3) {
        b.heldAt ??= now()
        tx = edgeX
        tz = ((p.n % 3) - 1) * 2
        const foes = [...players.values()].filter((o) => inMatchView(o) && o.team !== p.team && inner(o.x, o.z))
        const foe = foes.reduce((r, o) => (!r || Math.hypot(o.x - p.x, o.z - p.z) < Math.hypot(r.x - p.x, r.z - p.z) ? o : r), null)
        // 離內場邊緣至少 1.5 m 才丟；拿太久還沒就位就改為只要在外場就丟（規則 10 秒掉球）
        if (foe && !inner(p.x, p.z) && Math.abs(p.x) >= L + 1.5 && now() >= b.kickAt && (Math.hypot(tx - p.x, tz - p.z) < 0.6 || now() - b.heldAt > 6000)) {
          const t = Math.hypot(foe.x - p.x, foe.z - p.z) / 13
          const dir = Math.atan2(foe.x + (foe.vx ?? 0) * t * 0.5 - p.x, foe.z + (foe.vz ?? 0) * t * 0.5 - p.z)
          p.heading = dir
          b.kickAt = now() + 600
          b.heldAt = undefined
          sportAction(p, 'shoot', dir)
        }
      } else {
        b.heldAt = undefined
        const free = list.filter((o) => o.holder === 0xff && o.y < 1.6).sort((a, c) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(c.x - p.x, c.z - p.z))[0]
        tx = free ? free.x : edgeX
        tz = free ? free.z : 0
        if (free && now() >= b.kickAt && Math.hypot(free.x - p.x, free.z - p.z) < 0.9) {
          b.kickAt = now() + 400
          sportAction(p, 'grab', 0)
        }
      }
    } else {
      // 防守方：每 1.5～2.5 秒換一個內場裡的閒晃點；有飛行中的球靠近（4 m 內）就垂直於球來向閃開
      if (!b.wanderAt || now() >= b.wanderAt) {
        b.wanderAt = now() + 1500 + Math.random() * 1000
        b.dx = (Math.random() - 0.5) * 10
        b.dz = (Math.random() - 0.5) * 6
      }
      tx = b.dx
      tz = b.dz
      const fly = list.find((o) => o.holder === 0xff && o.y > 0.3 && Math.hypot(o.vx, o.vz) > 3 && Math.hypot(o.x - p.x, o.z - p.z) < 4)
      // 每個決策只有 35% 反應，免得機器人躲得太好、永遠打不中
      if (fly && Math.random() < 0.35) {
        const v = Math.hypot(fly.vx, fly.vz)
        const side = (fly.x - p.x) * fly.vz - (fly.z - p.z) * fly.vx >= 0 ? 1 : -1
        tx = Math.max(-5, Math.min(5, p.x - (fly.vz / v) * side * 2))
        tz = Math.max(-3, Math.min(3, p.z + (fly.vx / v) * side * 2))
      }
    }
  } else if (ball) {
    const goalX = p.team === 1 ? -FOOTBALL.goalX : FOOTBALL.goalX
    const gx = goalX - ball.x
    const gz = -ball.z
    const gl = Math.hypot(gx, gz) || 1
    const bx = ball.x - p.x
    const bz = ball.z - p.z
    const bl = Math.hypot(bx, bz)
    speed = ARENA_BOT_SPEED
    if (ball.frozen) {
      // 等開球：各自退回自己的半場
      tx = p.team === 1 ? 3 : -3
      tz = ((p.n % 5) - 2) * 2
    } else if (bl < BOT_KICK_DIST && (bx * gx + bz * gz) / (bl * gl || 1) > BOT_AIM_COS) {
      p.heading = Math.atan2(bx, bz)
      if (now() >= b.kickAt) {
        b.kickAt = now() + 1000 + Math.random() * 1000
        sportAction(p, 'kick', Math.atan2(gx, gz) + (Math.random() - 0.5) * 0.5)
      }
      tx = ball.x
      tz = ball.z
    } else if (bl < 2.5) {
      // 繞到球的後方（球與對方球門的連線上）再推進；人在球前面時先往側邊繞，直直走過去會把球帶向自己的球門
      const along = (-bx * gx - bz * gz) / gl
      const side = (-bx * -gz + -bz * gx) >= 0 ? 1 : -1
      const wide = along > -0.3 ? 1.2 : 0
      tx = ball.x - (gx / gl) * 0.7 + (-gz / gl) * side * wide
      tz = ball.z - (gz / gl) * 0.7 + (gx / gl) * side * wide
    } else {
      tx = ball.x
      tz = ball.z
    }
  } else if (b.wait > 0) {
    b.wait -= dt
    if (b.wait <= 0) {
      b.tx = pick(ROAM.arena.x)
      b.tz = pick(ROAM.arena.z)
    }
    return
  }
  const dx = tx - p.x
  const dz = tz - p.z
  const d = Math.hypot(dx, dz)
  if (d < 0.2) {
    if (!ball) b.wait = 2 + Math.random() * 4
    if (p.moving) queueMove(p, false)
    trackVel(p, true)
    return
  }
  const step = Math.min(d, speed * dt)
  p.heading = Math.atan2(dx, dz)
  const nx = Math.max(-17.5, Math.min(17.5, p.x + (dx / d) * step))
  const nz = Math.max(-11.5, Math.min(11.5, p.z + (dz / d) * step))
  moveWithCollision(p, nx, nz, 0, false)
  queueMove(p, true)
  trackVel(p, false)
}

/** 合力敲鐘的小隊：{ members, deadline }，同時只有一組。 */
let bellCrew = null
const BELL_CREW_WAIT_MS = 30_000
const BELL_STATION_FREE_M = 0.6
/** 以 leader 為首組隊：隨機 1／2／3 人（40／35／25%），受閒著的庭院機器人與沒人佔的站位限制，各分到不同站位後走過去。 */
const startBellCrew = (leader) => {
  const taken = (st) => [...players.values()].some((o) => o !== leader && o.zone === 'courtyard' && Math.hypot(o.x - st.x, o.z - st.z) < BELL_STATION_FREE_M)
  const stations = BELL_STATIONS.filter((st) => !taken(st)).sort(() => Math.random() - 0.5)
  const idle = [...players.values()].filter(
    (o) => o !== leader && o.bot && o.zone === 'courtyard' && !o.bot.bell && !(o.riding != null) && !(now() < (o.bot.busyUntil ?? 0)) && !(o.bot.canDrive && now() > (o.bot.nextClaimAt ?? 0)),
  ).sort(() => Math.random() - 0.5)
  const r = Math.random()
  const want = r < 0.4 ? 1 : r < 0.75 ? 2 : 3
  const members = [leader, ...idle].slice(0, Math.min(want, stations.length))
  if (!members.length) return
  members.forEach((m, i) => {
    m.bot.bell = stations[i]
    m.bot.bellArrived = false
    m.bot.tx = stations[i].x
    m.bot.tz = stations[i].z
    m.bot.wait = 0
  })
  bellCrew = { members, deadline: now() + BELL_CREW_WAIT_MS }
  console.log(`[mock] 合力敲鐘：${members.length} 人前往鐘亭`)
}
/** 全員到位（或逾時）就各自在 0～400 毫秒內送出 bell；沒到的放回閒晃。 */
const tickBellCrew = () => {
  if (!bellCrew) return
  const here = bellCrew.members.filter((m) => m.bot.bellArrived)
  if (here.length < bellCrew.members.length && now() < bellCrew.deadline) return
  const release = (m, wait) => {
    m.bot.bell = null
    m.bot.bellArrived = false
    m.bot.wait = wait
  }
  const crew = bellCrew
  bellCrew = null
  // 等待期間若有真人敲過鐘（lastBellAt 更新），這一聲取消，遵守鐘聲未歇
  if (!here.length || now() - lastBellAt < BOT_BELL_GAP_MS) {
    crew.members.forEach((m) => release(m, 0.5))
    return
  }
  lastBellAt = now()
  for (const m of crew.members) {
    if (!here.includes(m)) {
      release(m, 0.5)
      continue
    }
    release(m, BOT_HOLD_S.bell + 0.4)
    setTimeout(() => {
      if (players.get(m.id) !== m) return
      broadcastAction(m, 'bell')
    }, Math.random() * 400)
  }
}

setInterval(() => {
  const dt = 0.1
  for (const p of players.values()) {
    if (!p.bot || now() < p.knockedUntil) continue
    const b = p.bot
    // 每 40～90 秒說一句（首句較早，方便測試）
    if ((b.chatIn -= dt) <= 0) {
      b.chatIn = 40 + Math.random() * 50
      broadcastChat(p, BOT_LINES[Math.floor(Math.random() * BOT_LINES.length)])
    }
    if (b.arena) {
      arenaBotStep(p, dt)
      continue
    }
    // 機器人開車邏輯
    if (p.riding !== null && p.riding !== undefined) {
      b.driveTime = (b.driveTime ?? 0) - dt
      b.steerIn = (b.steerIn ?? 0) - dt
      if (b.steerIn <= 0) {
        b.steerIn = 1 + Math.random() * 2
        b.driveDir = (Math.random() - 0.5) * Math.PI
      }
      sim.setInput(p.riding, { dir: b.driveDir, mag: 1.0 })
      const car = cars.get(p.riding)
      if (car) {
        car.lastInputAt = now()
        car.lastActiveDrive = now()
      }
      if (b.driveTime <= 0) {
        console.log(`[mock] 機器人 ${p.name} (${p.id}) 開車結束下車`)
        dismountPlayer(p)
        b.wait = 5 + Math.random() * 10
        b.nextClaimAt = now() + 25_000
      }
      continue
    }
    // 機器人領車邏輯：每 4 個庭院機器人有 1 個會去檔口領車
    if (p.zone === 'courtyard' && b.canDrive && !b.bell && now() > (b.nextClaimAt ?? 0)) {
      const dx = VEHICLES.booth.counter.x - p.x
      const dz = (VEHICLES.booth.counter.z + 1.5) - p.z
      const dist = Math.hypot(dx, dz)
      if (dist > VEHICLES.ride.boothRadius * 0.7) {
        b.tx = VEHICLES.booth.counter.x + (Math.random() - 0.5) * 1.5
        b.tz = VEHICLES.booth.counter.z + 1.2 + Math.random() * 0.8
        b.wait = 0
      } else {
        const kind = Math.floor(Math.random() * VEHICLES.kinds.length)
        const c = claimCar(p, kind)
        if (c !== null) {
          b.driveTime = 20 + Math.random() * 20
          b.driveDir = 0
          b.steerIn = 1.5
          console.log(`[mock] 機器人 ${p.name} (${p.id}) 於檔口領車 ${c} (車種 ${kind})，預計行駛 ${b.driveTime.toFixed(0)} 秒`)
        } else {
          b.nextClaimAt = now() + 10_000
        }
      }
    }
    if (b.wait > 0) {
      b.wait -= dt
      if (b.wait <= 0) {
        b.tx = pick(ROAM[p.zone].x)
        b.tz = pick(ROAM[p.zone].z)
      }
      continue
    }
    const dx = b.tx - p.x
    const dz = b.tz - p.z
    const d = Math.hypot(dx, dz)
    if (d < 0.2 && b.bell) {
      // 到站位：貼齊座標、面向鐘，站著等同伴（被推開了下一個 tick 會走回來）
      p.x = b.bell.x
      p.z = b.bell.z
      p.heading = b.bell.heading
      b.bellArrived = true
      b.wait = 0
      queueMove(p, false)
      continue
    }
    if (d < 0.2) {
      b.wait = 2 + Math.random() * 6
      queueMove(p, false)
      if (Math.random() < 0.6) {
        const id = BOT_ACTIONS[p.zone][Math.floor(Math.random() * BOT_ACTIONS[p.zone].length)]
        if (id === 'bell') {
          // 敲鐘改成「合力」：不原地敲，由這個機器人帶 0～2 個閒著的機器人一起走到鐘亭站位，到齊後才一起敲
          if (!bellCrew && now() - lastBellAt >= BOT_BELL_GAP_MS) startBellCrew(p)
          continue
        }
        b.wait = Math.max(b.wait, BOT_HOLD_S[id] ?? 0)
        // 動作做完前不被拉去敲鐘
        b.busyUntil = now() + (BOT_HOLD_S[id] ?? 0) * 1000
        broadcastAction(p, id)
      }
      continue
    }
    const step = Math.min(d, 2.2 * dt)
    p.heading = Math.atan2(dx, dz)
    const fromX = p.x
    const fromZ = p.z
    moveWithCollision(p, p.x + (dx / d) * step, p.z + (dz / d) * step, 0, false)
    // 被擋住幾乎走不動：換一個目的地，免得機器人一直頂著人
    if (!b.bell && Math.hypot(p.x - fromX, p.z - fromZ) < step * 0.2 && Math.random() < 0.1) b.wait = 0.5
    queueMove(p, true)
  }
  tickBellCrew()
  // 每個 tick 的全體分離（剛進場、剛換場景時重疊的人慢慢分開），並記下這個 tick 的位置
  for (const zone of ZONES) {
    const here = [...players.values()].filter((p) => p.zone === zone && collides(p))
    for (const m of separate(here.map((p) => ({ n: p.n, x: p.x, z: p.z })), validAt(zone))) {
      const p = here.find((q) => q.n === m.n)
      p.x = m.x
      p.z = m.z
      dirty.add(p)
      syncSelf(p)
    }
  }
  for (const p of players.values()) {
    p.trail = [{ x: p.x, z: p.z }, ...(p.trail ?? [])].slice(0, 4)
  }
  // 停止看門狗：真人最後一則位置是 move 且超過 1 秒沒有新位置，視為停止。
  const t = now()
  for (const p of players.values()) settleChant(p, t)
  for (const p of players.values()) if (p.ws && p.moving && t - p.lastPosAt > STOP_WATCHDOG_MS) queueMove(p, false)
  // 每個 tick 對每位真人送一則批次位置：只含有變動、且與收件人同場景的其他未騎乘玩家。
  if (dirty.size) {
    for (const to of players.values()) {
      if (!to.ws) continue
      const list = [...dirty].filter((p) => p !== to && p.zone === to.zone && players.get(p.id) === p && !p.riding).map(tuple)
      if (list.length) sendTuples(to.ws, 'moves', list)
    }
    dirty.clear()
  }
}, 100)

wss.on('connection', (ws) => {
  let me = null

  ws.on('message', (raw) => {
    let m
    try {
      m = JSON.parse(raw.toString())
    } catch {
      return
    }
    if (m.t === 'hello') {
      if (me) return
      if (m.v !== PROTOCOL_VERSION) {
        send(ws, { t: 'error', code: 'unsupported_version', message: `Protocol version ${PROTOCOL_VERSION} required` })
        ws.close(1008, 'unsupported version')
        return
      }
      const wanted = validOutfit(m.outfit) ? m.outfit : undefined
      const wantedMerit = validMerit(m.merit) ? m.merit : undefined
      const auth = authOf(typeof m.session === 'string' ? m.session : undefined)
      // 恢復連線：保留期內以 resumeToken 找回原玩家；hello 帶了有效且不同的衣裝以它為準，並通知其他人。
      const old = typeof m.resumeToken === 'string' && [...players.values()].find((p) => p.token === m.resumeToken && !p.ws)
      if (old) {
        clearTimeout(old.graceTimer)
        old.graceTimer = null
        old.ws = ws
        old.token = `t-${nextId++}`
        old.lastPosAt = now()
        me = old
        const changed = wanted !== undefined && wanted !== old.outfit
        if (changed) old.outfit = wanted
        const meritChanged = wantedMerit !== undefined && wantedMerit !== (old.merit ?? 0)
        if (meritChanged) old.merit = wantedMerit
        // 與正式伺服器相同：恢復時採用 hello.name（清理後不同才改），welcome 已是新名字，再對全房廣播 name。
        const name = cleanName(m.name)
        const renamed = name !== old.name
        if (renamed) old.name = name
        send(ws, { t: 'welcome', selfId: old.id, room: 'mock-1', resumeToken: old.token, serverTime: now(), players: [...players.values()].map(welcomeSnapshot), cars: carSnapshots(), auth })
        sendMerits(ws)
        sendTitles(me)
        if (renamed) for (const p of players.values()) if (p.ws) send(p.ws, { t: 'name', id: old.id, name })
        if (changed) broadcast({ t: 'outfit', id: old.id, outfit: old.outfit }, old.id)
        if (meritChanged) broadcast({ t: 'merit', id: old.id, merit: old.merit }, old.id)
        if (welcomeFair() !== null) send(ws, { t: 'fair', open: welcomeFair() })
        if (arenaLayout !== 0) send(ws, { t: 'arena', layout: arenaLayout })
        if (match.on) send(ws, match.message())
        if (match.on) sendRound(ws)
        return
      }
      const n = allocN()
      if (n === null) return ws.close(1013, 'server busy')
      const id = `p-${nextId++}`
      me = {
        token: `t-${nextId++}`,
        outfit: wanted ?? 0,
        merit: wantedMerit ?? 0,
        id,
        n,
        name: cleanName(m.name),
        lastRenameAt: 0,
        x: (Math.random() - 0.5) * 4,
        z: 11,
        heading: Math.PI,
        zone: 'courtyard',
        moving: false,
        riding: null,
        lastPosAt: now(),
        ws,
      }
      players.set(id, me)
      send(ws, {
        t: 'welcome',
        selfId: id,
        room: 'mock-1',
        resumeToken: me.token,
        serverTime: now(),
        players: [...players.values()].map(welcomeSnapshot),
        cars: carSnapshots(),
        auth,
      })
      sendMerits(ws)
      sendTitles(me)
      if (welcomeFair() !== null) send(ws, { t: 'fair', open: welcomeFair() })
      if (arenaLayout !== 0) send(ws, { t: 'arena', layout: arenaLayout })
      if (match.on) send(ws, match.message())
      if (match.on) sendRound(ws)
      broadcast({ t: 'join', player: snapshot(me) }, id)
      return
    }
    if (!me) return
    switch (m.t) {
      case 'move':
      case 'stop':
        if (now() < me.knockedUntil) break
        if (me.riding !== null && me.riding !== undefined) break
        Object.assign(me, { heading: m.heading, lastPosAt: now() })
        moveWithCollision(me, m.x, m.z, TOLERANCE, true)
        queueMove(me, m.t === 'move')
        trackVel(me, m.t === 'stop')
        break
      case 'zone':
        if (me.riding !== null && me.riding !== undefined) {
          send(ws, { t: 'error', code: 'dismount_first', message: '請先下車再離開' })
          return
        }
        // 正式伺服器應驗證玩家確實站在出入口，並以伺服器端的落點為準。
        if (!ZONES.includes(m.zone)) return
        if (m.zone !== 'arena') {
          clearTeam(me)
          clearHold(me)
        }
        resetVel(me)
        const leftArena = me.zone === 'arena' && m.zone !== 'arena'
        // 位置歷史是舊場景的座標，換場景就清掉，碰撞才不會撞到舊場景的殘影
        settleChant(me, now())
        me.chantAt = null
        Object.assign(me, { zone: m.zone, x: m.x, z: m.z, heading: m.heading, trail: [] })
        me.moving = false
        dirty.delete(me)
        if (leftArena) syncMatchAfterLeave()
        // 先對同房所有人廣播 zone，再把新場景所有其他玩家的目前位置整批送給切換者。
        broadcast({ t: 'zone', id: me.id, zone: m.zone, x: m.x, z: m.z, heading: m.heading })
        sendTuples(ws, 'sync', [...players.values()].filter((p) => p !== me && p.zone === me.zone && !p.riding).map(tuple))
        break
      case 'action': {
        const seenReq = me.seenReq ??= new Map()
        const cached = seenReq.get(m.reqId)
        if (cached) return send(ws, cached)
        if (seenReq.size >= 64) seenReq.delete(seenReq.keys().next().value)
        const reject = (reason) => {
          const ack = { t: 'ack', reqId: m.reqId, ok: false, reason }
          seenReq.set(m.reqId, ack)
          send(ws, ack)
        }
        // 順序同正式伺服器：data 先於未知動作
        if (!actionDataOk(m.id, m.data)) return reject('unsupported_data')
        const t = now()
        const flash = m.id === 'flash_step_left' || m.id === 'flash_step_right'
        const kick = m.id === 'wanderer_kick_left' || m.id === 'wanderer_kick_right'
        if (t < me.knockedUntil) return reject('knocked')
        if (flash || kick) {
          if (me.riding != null) return reject('riding')
          if (t < me.kickAt + 850 || t < me.flashAt + (flash ? 800 : 600)) return reject('rate_limited')
          if (flash) {
            me.flashAt = t
            me.dodged = new Set()
          }
          if (kick) me.kickAt = t
        }
        if (SPORT_ACTIONS.includes(m.id)) {
          // 被規則拒絕的也算進額度
          const reason = takeSportToken(me) ? sportAction(me, m.id, m.data?.dir ?? 0) : 'rate_limited'
          if (reason !== null) return reject(reason)
          const ok = { t: 'ack', reqId: m.reqId, ok: true }
          seenReq.set(m.reqId, ok)
          return send(ws, ok)
        }
        const ack = { t: 'ack', reqId: m.reqId, ok: ACTIONS.includes(m.id), reason: ACTIONS.includes(m.id) ? undefined : 'unknown_action' }
        seenReq.set(m.reqId, ack)
        send(ws, ack)
        if (ack.ok && m.id === 'jump') me.jumpAt = now()
        if (ack.ok && m.id === 'bell') lastBellAt = now()
        if (ack.ok) broadcastAction(me, m.id)
        if (ack.ok && kick) kickForward(me, t)
        break
      }
      case 'chat':
        if (typeof m.text === 'string' && m.text.length <= 512 && takeChatToken(me)) broadcastChat(me, m.text)
        break
      case 'fair':
        // 當下就做「開放 → 關閉」偵測：只靠 physicsStep 取樣會漏掉兩步之間的「開 → 領車 → 關」
        if (typeof m.open !== 'boolean' || !takeToken(me, 'outfit')) break
        fairOverride = m.open
        broadcast({ t: 'fair', open: fairOverride })
        if (sessionWasOpen && !fairOverride) closeSession()
        sessionWasOpen = fairOverride
        break
      case 'arena':
        if (!Number.isInteger(m.layout) || m.layout < 0 || m.layout > 255 || !takeToken(me, 'outfit')) break
        if (me.zone !== 'arena' || m.layout >= ARENA_LAYOUT_COUNT || m.layout === arenaLayout) break
        {
          const stopped = match.stop()
          if (stopped) announceMatch(stopped)
        }
        arenaLayout = m.layout
        broadcast({ t: 'arena', layout: arenaLayout })
        break
      case 'match': {
        if (typeof m.on !== 'boolean' || !takeToken(me, 'outfit')) break
        if (me.zone !== 'arena' || m.on === match.on) break
        const err = m.on ? match.startError(arenaLayout, matchViews(Date.now())) : null
        if (err) {
          send(ws, { t: 'error', code: err, message: '目前無法開始比賽' })
          break
        }
        const msg = m.on ? match.start(arenaLayout, Date.now()) : match.stop()
        if (msg) announceMatch(msg)
        // 輪流進攻的運動（躲避球）：開賽時接著送第一則 round，倒數才看得到
        const round = msg && m.on ? match.roundMessage(Date.now()) : null
        if (round) broadcast(round)
        break
      }
      case 'team':
        if (!Number.isInteger(m.team) || m.team < 0 || m.team > 255 || !takeToken(me, 'team')) break
        if (me.zone !== 'arena' || m.team > 2 || m.team === (me.team ?? 0)) break
        me.team = m.team
        broadcast({ t: 'team', id: me.id, team: me.team })
        break
      case 'broom': {
        if (!takeToken(me, 'broom', 500)) {
          send(ws, { t: 'error', code: 'rate_limited', message: 'Too many requests, try again shortly' })
          break
        }
        const op = m.op
        const atShed = Math.hypot(me.x - TOOL_SHED_ENTRANCE.x, me.z - TOOL_SHED_ENTRANCE.z) <= 2
        const other = players.get(op?.give)
        const valid = me.zone === 'courtyard' && collides(me) && (
          (op === 'take' && atShed && !me.broom) ||
          (me.broom && (op === 'drop' || (op === 'return' && atShed) ||
            (other && other.zone === me.zone && collides(other) && !other.broom &&
              Math.hypot(me.x - other.x, me.z - other.z) <= 2))))
        if (!valid) {
          send(ws, { t: 'error', code: 'broom_unavailable', message: 'Broom unavailable' })
          break
        }
        me.broom = op === 'take'
        if (other) other.broom = true
        broadcast({ t: 'broom', id: me.id, held: me.broom, to: other?.id })
        break
      }
      case 'outfit':
        if (!takeToken(me, 'outfit') || !validOutfit(m.outfit) || m.outfit === me.outfit) break
        me.outfit = m.outfit
        broadcast({ t: 'outfit', id: me.id, outfit: me.outfit })
        break
      case 'title': {
        if (!takeToken(me, 'outfit') || (m.track !== null && (!isTitleTrack(m.track) || !me.unlocked?.[m.track]))) break
        me.titleManual = true
        if (m.track === (me.title?.track ?? null)) break
        me.title = m.track === null ? null : { track: m.track, tier: me.unlocked[m.track] }
        broadcast({ t: 'title', id: me.id, ...(me.title ?? { track: null }) })
        break
      }
      case 'merit':
        if (!takeToken(me, 'merit') || !validMerit(m.merit) || m.merit === (me.merit ?? 0)) break
        me.merit = m.merit
        broadcast({ t: 'merit', id: me.id, merit: me.merit })
        break
      case 'rename': {
        if (typeof m.name !== 'string') return
        const t = now()
        if (t - me.lastRenameAt < RENAME_MIN_INTERVAL_MS) return
        me.lastRenameAt = t
        me.name = cleanName(m.name)
        // 送給同房所有人（含本人、不分場景）
        for (const p of players.values()) if (p.ws) send(p.ws, { t: 'name', id: me.id, name: me.name })
        break
      }
      case 'ping':
        send(ws, { t: 'pong', ts: m.ts, serverTime: now() })
        break
      case 'claim':
      case 'ride_claim': {
        if (!sessionOpen()) {
          send(ws, SESSION_CLOSED)
          break
        }
        const c = claimCar(me, null)
        if (c === null) {
          send(ws, { t: 'error', code: 'car_unavailable', message: '目前無法領車' })
        }
        break
      }
      case 'ride':
      case 'ride_mount':
      case 'ride_dismount': {
        if (m.car === null || m.car === undefined || m.t === 'ride_dismount') {
          dismountPlayer(me)
        } else if (!sessionOpen()) {
          send(ws, SESSION_CLOSED)
        } else {
          const ok = mountCar(me, m.car)
          if (!ok) {
            send(ws, { t: 'error', code: 'car_unavailable', message: '無法上車' })
          }
        }
        break
      }
      case 'drive': {
        if (me.riding !== null && me.riding !== undefined) {
          me.lastDriveSeq = m.seq ?? 0
          // 線上值是量化過的整數（0..255），要換回弧度與 0..1 才能交給模擬。
          const { dir, mag } = dequantizeDrive(typeof m.dir === 'number' ? m.dir : 0, typeof m.mag === 'number' ? m.mag : 0)
          sim.setInput(me.riding, { dir, mag })
          const car = cars.get(me.riding)
          if (car) {
            car.lastInputAt = now()
            if (mag > 0) car.lastActiveDrive = now()
          }
        }
        break
      }
    }
  })

  ws.on('close', () => {
    if (!me || me.ws !== ws) return // 已被新連線取代
    const p = me
    if (p.riding !== null && p.riding !== undefined) {
      dismountPlayer(p)
    }
    // 斷線保留：保留期內可用 resumeToken 恢復，期滿才廣播 leave。
    p.ws = null
    settleChant(p, now())
    p.chantAt = null
    // 隊伍不等保留期：不讓不在線的人佔著隊伍（ws 先清掉，廣播不會送回這條已關的連線）
    clearTeam(p)
    clearHold(p)
    syncMatchAfterLeave()
    if (p.moving) queueMove(p, false)
    p.graceTimer = setTimeout(() => {
      players.delete(p.id)
      dirty.delete(p)
      broadcast({ t: 'leave', id: p.id })
    }, RESUME_GRACE_MS)
  })
})

console.log(`mock server ws://localhost:${PORT}/ws，機器人 ${BOTS} 個；開發用假登入 http://localhost:${PORT}/auth/providers`)
