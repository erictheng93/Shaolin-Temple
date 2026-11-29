# 演武場與場地佈置切換 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增第三個場景「演武場」（從庭院山門進出），以及由伺服器保存、全房同步、可手動切換的場地佈置。

**Architecture:** 場景資料層（`zones.ts`／`world.rs`）本來就是表格，只加資料；`GameCore` 把寫死的庭院／殿內二選一改成每場景一份顯示設定。佈置狀態比照既有的 `fair` 訊息：JSON 上行、伺服器保存並廣播全房、`welcome` 後補送，不升協定版本。

**Tech Stack:** Vue 3.5 + TypeScript + Three.js（`web/`）、Rust + Axum（`server/`）、Node mock 伺服器（`web/scripts/mock-server.mjs`）。

**Spec:** `docs/superpowers/specs/2026-11-29-arena-zone-design.md`（實作前先讀完；專案規範見 `CLAUDE.md`、`AGENTS.md`）

## Global Constraints

- **不可改動庭院幾何**：`web/src/game/render/TempleScene.ts` 的幾何、`world/layout.ts` 的 `WORLD_BOUNDS`／`SOLIDS`／`TREES`、`OUTDOOR_SUN_POSITION`、`BAKE_SETTINGS` 都不動；`courtyardBake.test.ts` 必須不重烘就通過。`DOORWAY_VIEW_VERSION`、`INTERIOR_VIEW_VERSION` 不變。
- 協定維持 v6（`PROTOCOL_VERSION` 不變）。
- 演武場不烘焙、地面不畫固定的線；**不可共用庭院的材質實例**（庭院材質帶烘焙的 `aoMap` 與 `patchBakedSun`），用同一份貼圖另建材質。
- GPU 資源走 `ResourceTracker`；新子系統由 `GameCore` 建立並在 `dispose` 釋放；改畫面狀態要 `wake()`。
- 字串：`web/src/i18n/zh-Hant.ts` 加 key，補齊 `en`／`ja`／`vi`；核心裡存 key、顯示當下才 `t()`。
- 說明、註解、commit 訊息用繁體中文，識別字用英文。
- 每個 task 結束前：`web/` 跑 `npm run typecheck && npm test`；動到 `server/` 時跑 `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`。
- 不做：球、計分、時段、佈置物件的碰撞、碰碰車搬家。

## Review Focus

1. **佈置在還沒進過演武場時就收到**（`ArenaScene` 尚未建立）：走進去時要直接是正確的佈置。→ Task 4 測試。
2. **舊分頁收到不認得的佈置編號**（之後新增佈置）：當作空場，不可丟例外、不可整則訊息解不出來。→ Task 3、Task 4 測試。
3. **重連／重新整理後佈置狀態**：`welcome` 先重設為 0，補送的 `arena` 再套上；伺服器佈置已回到 0 時不補送，前端不可停在舊值。→ Task 4 測試。
4. **騎著碰碰車開到山門前**：不可轉景，只提示先下車（既有行為要對新出入口成立）；且車開進出入口範圍不可讓下車後立刻被傳走。→ Task 2 手動確認。
5. **在演武場時收到庭院的車輛／鐘相關訊息**：不可顯示車、鐘不擺，但鐘聲要響。→ Task 2 測試（鐘聲音量）與手動確認。

## 檔案結構

| 檔案 | 責任 |
|---|---|
| `web/src/game/world/zones.ts`（改） | `'arena'` 場景與兩個出入口 |
| `web/src/game/world/arena.ts`（新） | 佈置清單 `ARENA_LAYOUTS`、`normalizeArenaLayout()` |
| `web/src/game/render/ArenaScene.ts`（新） | 演武場的地面、牆、山門；`setLayout()` |
| `web/src/game/render/arenaLayouts.ts`（新） | 各佈置的外觀建構（足球線與球門、羽球線與網） |
| `web/src/game/GameCore.ts`（改） | 每場景顯示設定、`arenaLayout` 狀態、`UiState.arena` |
| `web/src/game/net/protocol.ts`、`NetworkClient.ts`（改） | `arena` 訊息、`sendArena()` |
| `web/src/ui/ArenaPanel.vue`（新）、`App.vue`（改） | 「場地」按鈕與清單 |
| `server/src/world.rs`、`protocol.rs`、`room.rs`、`connection.rs`、`rate_limit.rs`、`metrics.rs`（改） | 場景、訊息、狀態、廣播 |
| `web/scripts/mock-server.mjs`（改） | 同一套規則 |
| `server/tests/protocol-v6.json`（改） | `arenaLayoutCount` 與有效／無效的 `arena` |

---

### Task 1: GameCore 每場景顯示設定（行為不變的重構）

**Files:**
- Modify: `web/src/game/GameCore.ts`（`applyZone()` 約 1026–1071 行、`beginZoneTransition()` 1015 行、每幀更新 918–941 行、點擊移動 974 行、`dispose` 701 行）

**Interfaces:**
- Produces（`GameCore.ts` 內部，供 Task 2 加一筆）：

```ts
interface ZoneView {
  /** 第一次進入時建立場景並加進 renderer.scene；之後回傳同一個。 */
  ensure(): { root: THREE.Object3D; walkSurface: THREE.Object3D; update?(t: number, dt: number): void }
  env: typeof HALL_ENV | typeof OUTDOOR_ENV
  indoor: boolean
}
// private readonly zoneViews: Record<ZoneId, ZoneView>
```

- [ ] **Step 1:** 在 `GameCore` 建立 `zoneViews`（`courtyard` → `this.temple`、`OUTDOOR_ENV`、`indoor: false`；`hall` → 延遲 `buildHallScene(...)`、`HALL_ENV`、`indoor: true`）。`applyZone()` 改成：`ensure()` 目標場景、所有已建立場景的 `root.visible = (id === zone)`、`setEnvironment(view.env)`、`audio.setIndoor(view.indoor)`。點擊移動的地面改用目前場景的 `walkSurface`。進場提示改成 `portal.to === 'courtyard' ? 'zone.returned' : 'zone.entered'`。
- [ ] **Step 2:** 保留不動：`this.zone === 'courtyard'` 的判斷（撞木、車、庭院環境動畫）、殿內抬頭看神像的 `lookUp`（只屬於殿內）、`this.hall?.update` 改走 `update?.()` 亦可。
- [ ] **Step 3:** `cd web && npm run typecheck && npm test` → 全部通過（含 `gameCoreWiring.test.ts`）。
- [ ] **Step 4:** `npm run dev`，瀏覽器確認：進殿、出殿、鏡頭還原、殿內音效與環境光與重構前相同。
- [ ] **Step 5:** Commit：`重構：GameCore 的場景顯示改成每場景一份設定`

---

### Task 2: 演武場場景（三邊的場景資料＋空場的畫面＋鐘聲）

**Files:**
- Modify: `web/src/game/world/zones.ts`、`web/src/game/world/zones.test.ts`
- Create: `web/src/game/render/ArenaScene.ts`
- Modify: `web/src/game/GameCore.ts`（`zoneViews.arena`、`dispose`）
- Modify: `web/src/game/gameplay/modules/bell.ts`（約 87–95 行）與其測試
- Modify: `web/src/i18n/{zh-Hant,en,ja,vi}.ts`
- Modify: `server/src/world.rs`、`server/src/room/tests.rs`
- Modify: `web/scripts/mock-server.mjs`（55 行 `ZONES`）

**Interfaces:**
- Consumes: Task 1 的 `ZoneView`。
- Produces:

```ts
// zones.ts
export type ZoneId = 'courtyard' | 'hall' | 'arena'   // ZONE_IDS 加在尾端
// ArenaScene.ts
export interface ArenaScene { root: THREE.Group; walkSurface: THREE.Object3D; setLayout(n: number): void; dispose(): void }
export function buildArenaScene(renderer: THREE.WebGLRenderer, tracker: ResourceTracker, preset: QualityPreset): ArenaScene
```

Task 2 的 `setLayout` 先是空函式（Task 4 實作）。

**數值（三邊都用這組）：**

| 項目 | 值 |
|---|---|
| 演武場 bounds | `minX -18, maxX 18, minZ -12, maxZ 12`，無障礙物 |
| 演武場 spawn | `x 0, z -10, heading 0` |
| 庭院 → 演武場 出入口 rect | `minX -2.2, maxX 2.2, minZ 17.2, maxZ 18`；落點 `(0, -10, 0)` |
| 庭院側 tapArea | `minX -2.6, maxX 2.6, minZ 17.2, maxZ 1000` |
| 演武場 → 庭院 出入口 rect | `minX -2.2, maxX 2.2, minZ -12, maxZ -11.3`；落點 `(0, 15.8, Math.PI)` |
| 演武場側 tapArea | `minX -2.6, maxX 2.6, minZ -1000, maxZ -11.3` |
| 鏡頭 | `cameraBounds: null`、`camera: { distance: 12, min: 5, max: 24 }`、`restoreCamera: false` |
| 名稱 key | `zone.arena`：演武場／Training Ground／演武場／Võ trường |

- [ ] **Step 1: 前端測試（先失敗）** 在 `zones.test.ts` 加：

```ts
it('庭院山門與演武場互通，落點不在對向出入口內', () => {
  const out = portalAt('courtyard', 0, 17.6)!
  expect(out.to).toBe('arena')
  expect(portalAt('arena', out.spawn.x, out.spawn.z)).toBeNull()
  const back = portalAt('arena', 0, -11.6)!
  expect(back.to).toBe('courtyard')
  expect(portalAt('courtyard', back.spawn.x, back.spawn.z)).toBeNull()
  expect(back.spawn).toEqual({ x: 0, z: 15.8, heading: Math.PI })
})
it('點山門一帶（含圍牆外）走向出入口', () => {
  expect(portalForTap('courtyard', 1, 21)?.to).toBe('arena')
  expect(portalForTap('courtyard', 0, -10)?.to).toBe('hall')
})
```

並確認檔內既有的「落點不卡進障礙物、不來回瞬移」檢查是對 `ZONE_IDS` 全部跑（不是就改成全部）。
- [ ] **Step 2:** `npx vitest run src/game/world/zones.test.ts` → FAIL。
- [ ] **Step 3:** 實作 `zones.ts`（上表數值）與四個語言的 `zone.arena`。`portalForTap` 目前取第一個命中的出入口，兩個 tapArea 不重疊所以不必改。
- [ ] **Step 4: 鐘聲測試（先失敗）** 在 `bell.ts` 的測試加：演武場收到庭院的 bell 時，以 `bellHallGain()` 的音量播放、`lowpass` 未設定；不呼叫 `swingBell`。實作：把 `else if (zone === 'hall')` 那一支擴成殿內與演武場共用音量，只有殿內帶 `lowpass: BELL_HALL_LOWPASS_HZ`。
- [ ] **Step 5: `ArenaScene.ts`** 依 spec「演武場場景」：一片鋪石地面（涵蓋可走範圍外擴到牆腳；用庭院鋪面的同一份貼圖另建材質）、北側（`z ≈ -13.5`）寺院外牆與山門（門洞寬 5.2，造型照 `TempleScene.ts` 431–447 行的圍牆與門柱）、其餘三側矮石牆（離可走範圍約 3 公尺）、牆外數棵樹。靜態物件用 `mergeStatic`。`walkSurface` 是地面。場景本身 ≤ 6 draw call。
- [ ] **Step 6:** `GameCore`：`zoneViews.arena`（延遲 `buildArenaScene`、`OUTDOOR_ENV`、`indoor: false`），`dispose` 釋放。確認 `Players`、`IncenseSystem.setZone`、`Vehicles.setLocalZone` 傳入 `'arena'` 不需修改（讀過各自的實作再下結論）。跪拜、誦經、敲鐘、上香在演武場按下時回各自既有的原因字串；上香若因找不到香爐而回傳的原因不合用，沿用它現有的「找不到」訊息即可。
- [ ] **Step 7: 後端測試（先失敗）** 在 `server/src/room/tests.rs` 比照既有 `hall` 的切換測試加 `courtyard_gate_leads_to_arena_and_back`：玩家移到 `(0, 17.6)` 送 `zone("arena")` → 收到 `Zone { zone: "arena", x: 0.0, z: -10.0, heading: 0.0 }`；移到 `(0, -11.6)` 送 `zone("courtyard")` → `(0.0, 15.8, PI)`；在 `(0, 0)` 送 `zone("arena")` → `invalid_zone`。
- [ ] **Step 8:** `server/src/world.rs`：加 `pub static ARENA: Zone`（上表數值，`obstacles`／`solids`／`trees` 皆 `&[]`）、`COURTYARD.portals` 加第二筆、`ZONES: [&Zone; 3]`。world.rs 內若有逐場景的既有測試（落點合法等）一併涵蓋。
- [ ] **Step 9:** mock：`ZONES` 加 `'arena'`。
- [ ] **Step 10:** 跑前端與後端的全部檢查（見 Global Constraints）；`courtyardBake.test.ts` 通過。
- [ ] **Step 11: 手動確認**（`npm run mock -- 20` ＋ `npm run dev`，兩個分頁）：往山門走到南緣淡出進演武場、面向 +z；另一分頁跟進來互相看得到、能聊天與合十；走回北側門洞回到庭院 `(0, 15.8)` 面向主殿；點山門會走過去；借車開到山門前只提示先下車，下車後不會立刻被傳走；在演武場時另一分頁在庭院敲鐘聽得到；殿內進出照常。
- [ ] **Step 12:** Commit：`新增演武場場景：從庭院山門進出（前端、伺服器、mock）`

---

### Task 3: `arena` 訊息（協定、伺服器、mock）

**Files:**
- Modify: `web/src/game/net/protocol.ts`、`web/src/game/net/NetworkClient.ts`
- Create: `web/src/game/net/arena.test.ts`
- Modify: `server/tests/protocol-v6.json`
- Modify: `server/src/protocol.rs`、`room.rs`、`connection.rs`、`rate_limit.rs`（`admit()` 的 `Outfit | Fair` 分支）、`metrics.rs`（名稱陣列尾端加 `"arena"`、編號接在 `Fair` 之後）
- Modify: `server/tests/protocol.rs`、`server/src/room/tests.rs`
- Modify: `web/scripts/mock-server.mjs`

**Interfaces:**
- Produces:

```ts
// protocol.ts
export const ARENA_LAYOUT_COUNT = 3
export const isArenaLayout = (v: unknown): v is number      // 整數 0..ARENA_LAYOUT_COUNT-1（上行）
export const isArenaLayoutWire = (v: unknown): v is number  // 整數 0..255（下行）
// ClientMessage 與 ServerMessage 各加： { t: 'arena'; layout: number }
// NetworkClient.ts
sendArena(layout: number): void   // 比照 sendFair：已連線才送，不先套用；!isArenaLayout 時不送
```

```rust
// protocol.rs
pub const ARENA_LAYOUT_COUNT: u8 = 3;
// ClientMessage::Arena { layout: u8 }（解析時不在 0..ARENA_LAYOUT_COUNT 即無效訊息，比照 outfit 的驗證函式）
// ServerMessage::Arena { layout: u8 }
// room.rs
// Room.arena_layout: u8（預設 0）、RoomCommand::Arena { who, layout }、fn set_arena(&mut self, who: &Who, layout: u8, now: Instant)
```

- [ ] **Step 1: 固定資料** `protocol-v6.json`：頂層加 `"arenaLayoutCount": 3`；`server` 與 `client` 各加 `{"t":"arena","layout":1}`；`invalid.server` 加「缺 layout」「layout 不是整數（1.5）」「layout 為 -1」；`invalid.client` 加同樣三則再加「layout 超出範圍（3）」。先看 `server/tests/protocol-v6-vectors.py` 是否會覆寫整個檔案；它只管二進位向量就手改 JSON。
- [ ] **Step 2: 前端測試（先失敗）** `arena.test.ts`（比照 `outfit.test.ts` 前半）：

```ts
expect(ARENA_LAYOUT_COUNT).toBe(fixtures.arenaLayoutCount)
for (const ok of [0, 2]) expect(isArenaLayout(ok)).toBe(true)
for (const bad of [-1, 3, 1.5, NaN, '1', null, undefined, true]) expect(isArenaLayout(bad)).toBe(false)
expect(decode(JSON.stringify({ t: 'arena', layout: 200 }))).toEqual({ t: 'arena', layout: 200 })  // 下行寬鬆
for (const bad of [-1, 256, 1.5, '1', undefined]) expect(decode(JSON.stringify({ t: 'arena', layout: bad }))).toBeNull()
expect(JSON.parse(encode({ t: 'arena', layout: 2 }))).toEqual({ t: 'arena', layout: 2 })
// NetworkClient（用檔內既有的 FakeSocket 寫法）：welcome 後 sendArena(1) 送出一則；sendArena(3) 不送；未連線不送
```

既有讀固定資料 `server`／`invalid.server` 的前端測試要能通過新增的幾則。
- [ ] **Step 3:** 實作 `protocol.ts`（型別、`decode()` 的 `case 'arena'`）與 `NetworkClient.sendArena()`。測試通過。
- [ ] **Step 4: 後端測試（先失敗）**
  - `server/tests/protocol.rs`：`fixtures["arenaLayoutCount"] == ARENA_LAYOUT_COUNT`（既有的有效／無效固定資料測試會自動涵蓋新訊息）。
  - `server/src/room/tests.rs`：
    - `arena_layout_broadcasts_to_the_whole_room`：A 在演武場、B 在庭院、C 在殿內；A 送 `arena 1` → 三人都收到 `Arena { layout: 1 }`。
    - `arena_layout_ignored_from_outside_the_arena`：B（庭院）送 `arena 2` → 沒有人收到，房間仍是原值。
    - `arena_layout_same_value_is_not_rebroadcast`：A 再送相同值 → 沒有廣播。
    - `arena_layout_is_replayed_after_welcome`：佈置為 1 時新玩家加入，`welcome` 之後收到 `Arena { layout: 1 }`；佈置為 0 時不補送。
- [ ] **Step 5:** 實作 Rust：`set_arena` 的條件是 `live(who)` 存在、`zone.id == world::ARENA.id`、與目前不同；通過就存下並 `broadcast(ServerMessage::Arena { layout }, now, |_| true)`。補送加在 `room.rs` 約 800–808 行送 `Fair` 的同一個函式裡（兩則都送得出去才回 `true`）。`connection.rs` 比照 `Fair` 轉給房間；`rate_limit.rs` 把 `Arena` 併入 `outfit` 桶。
- [ ] **Step 6:** mock（比照 947–964 行的 `fair`）：`let arenaLayout = 0`；`case 'arena'`：`Number.isInteger(m.layout) && m.layout >= 0 && m.layout < ARENA_LAYOUT_COUNT`、`me.zone === 'arena'`、與目前不同、`takeToken(me, 'fair')` 才接受並 `broadcast({ t: 'arena', layout })`；兩處送 `welcome` 的地方（約 881、914 行）在 `arenaLayout !== 0` 時補送。`ARENA_LAYOUT_COUNT` 從 `protocol.ts` 匯入。
- [ ] **Step 7:** 跑前端與後端的全部檢查。
- [ ] **Step 8:** Commit：`協定擴充：演武場佈置 arena 訊息（伺服器保存、全房廣播、welcome 後補送）`

---

### Task 4: 佈置清單、畫面與介面

**Files:**
- Create: `web/src/game/world/arena.ts`、`web/src/game/world/arena.test.ts`
- Create: `web/src/game/render/arenaLayouts.ts`
- Modify: `web/src/game/render/ArenaScene.ts`（`setLayout`）
- Create: `web/src/game/core/arenaState.ts`、`web/src/game/core/arenaState.test.ts`
- Modify: `web/src/game/GameCore.ts`、`web/src/App.vue`
- Create: `web/src/ui/ArenaPanel.vue`
- Modify: `web/src/i18n/{zh-Hant,en,ja,vi}.ts`

**Interfaces:**
- Consumes: Task 3 的 `ARENA_LAYOUT_COUNT`、`sendArena()`；Task 2 的 `ArenaScene.setLayout()`。
- Produces:

```ts
// world/arena.ts
export interface ArenaLayoutDef { id: number; key: 'empty' | 'football' | 'badminton'; label: MessageKey }
export const ARENA_LAYOUTS: readonly ArenaLayoutDef[]       // 長度 === ARENA_LAYOUT_COUNT，索引即編號
export function normalizeArenaLayout(n: number): number      // 不認得的編號 → 0

// core/arenaState.ts（不依賴 Three.js／DOM，比照 core/retime.ts 的作法）
export class ArenaState {
  layout: number                                   // 一律是正規化後的值，初始 0
  reset(): void                                    // welcome 時呼叫
  /** 回傳是否改變；改變時呼叫建構時給的 onChange(layout)。 */
  set(wire: number): boolean
}

// render/arenaLayouts.ts
export function buildArenaLayout(key: ArenaLayoutDef['key'], tracker: ResourceTracker): THREE.Group | null   // 'empty' → null

// GameCore
setArenaLayout(n: number): void                    // 連線時 net.sendArena(n)（不先套用）；離線模式直接套用
// UiState 加：arena: { layout: number; layouts: Array<{ id: number; label: string }> } | null（只在演武場時非 null）
```

**i18n（zh-Hant／en／ja／vi）：**

| key | zh-Hant | en | ja | vi |
|---|---|---|---|---|
| `arena.button` | 場地 | Field | 場地 | Sân |
| `arena.layout.empty` | 空場 | Open ground | 空き地 | Sân trống |
| `arena.layout.football` | 足球 | Football | サッカー | Bóng đá |
| `arena.layout.badminton` | 羽球 | Badminton | バドミントン | Cầu lông |
| `arena.changed` | 場地換成：{name} | Field changed to: {name} | 場地が変わりました：{name} | Sân đổi thành: {name} |

- [ ] **Step 1: 測試（先失敗）**

```ts
// arena.test.ts
expect(ARENA_LAYOUTS.length).toBe(ARENA_LAYOUT_COUNT)
ARENA_LAYOUTS.forEach((l, i) => expect(l.id).toBe(i))
expect(ARENA_LAYOUTS.map((l) => l.key)).toEqual(['empty', 'football', 'badminton'])
for (const n of [3, 200, 255]) expect(normalizeArenaLayout(n)).toBe(0)
expect(normalizeArenaLayout(2)).toBe(2)

// arenaState.test.ts
const seen: number[] = []
const s = new ArenaState((n) => seen.push(n))
expect(s.set(1)).toBe(true);  expect(s.set(1)).toBe(false)
expect(s.set(200)).toBe(true); expect(s.layout).toBe(0)        // 不認得的編號當空場（Review Focus 2）
s.set(2); s.reset(); expect(s.layout).toBe(0)                  // welcome 重設（Review Focus 3）
expect(seen).toEqual([1, 0, 2, 0])                             // reset 造成改變時也通知
```

- [ ] **Step 2:** 實作 `world/arena.ts` 與 `core/arenaState.ts`，測試通過。
- [ ] **Step 3: `arenaLayouts.ts`** 以演武場中心 `(0, 0)` 為場地中心：
  - `football`：外框 25（x）× 15（z）公尺、中線、半徑 3 的中圈；兩端（`x = ±12.5`）各一個寬 3、高 2、深 1 的球門框。
  - `badminton`：外框 13.4（x）× 6.1（z）公尺、中線下方不畫（網在 `x = 0`）、前發球線距網 1.98；球網高 1.55、兩側網柱。
  - 線是貼地（`y ≈ 0.01`）的薄片，白色、不受光照影響亦可；每個佈置的幾何依材質合併，≤ 2 draw call。資源走 `tracker`。
- [ ] **Step 4: `ArenaScene.setLayout(n)`**：每個佈置的 `Group` 第一次用到才 `buildArenaLayout`、加進 `root`，只顯示目前的。
- [ ] **Step 5: `GameCore` 接線**：
  - `private arena = new ArenaState((n) => { this.arenaScene?.setLayout(n); this.wake(); this.pushUi(true) })`。
  - `welcome`：`arena.reset()`（放在 `fairOverride = null` 旁，1209 行附近）。
  - 訊息分派加 `case 'arena'`：`const changed = this.arena.set(m.layout)`；`changed` 且 `this.zone === 'arena'` 且不是 welcome 之後的補送時 `toast('arena.changed', { name: t(ARENA_LAYOUTS[this.arena.layout]!.label) })`。「是否為補送」的判斷：`welcome` 時記下時間戳，之後 1 秒內收到的 `arena` 不提示。
  - `zoneViews.arena.ensure()` 建立場景後立刻 `setLayout(this.arena.layout)`（Review Focus 1）。
  - `setArenaLayout(n)`：`this.net.enabled` 時 `net.sendArena(n)`，否則 `arena.set(n)` 並自行提示。
  - `pushUi()`：`arena: this.zone === 'arena' ? { layout, layouts: ARENA_LAYOUTS.map(l => ({ id: l.id, label: t(l.label) })) } : null`。
- [ ] **Step 6: `ArenaPanel.vue`**：props `arena: UiState['arena']`，emit `pick: [id: number]`。`arena` 為 null 時不渲染。右側欄一顆「場地」按鈕（位置、尺寸、橫向矮畫面 `(orientation: landscape) and (max-height: 500px)` 的排法照 `RidePanel.vue` 的上車按鈕那一格），按下展開清單，目前佈置以 `aria-pressed="true"` 與樣式標示，點選後 emit 並收起；Esc 與點外面收起。按鈕是真的 `<button>`。`App.vue` 掛上並接 `@pick="(n) => core?.setArenaLayout(n)"`。z-index ≤ 10。
- [ ] **Step 7:** `cd web && npm run typecheck && npm test && npm run build`。
- [ ] **Step 8: 手動確認**（mock ＋ 兩個分頁）：兩人都在演武場，一人切到足球 → 兩邊都換、都看到提示；另一人在庭院時不提示，走進來直接是足球；重新整理後仍是足球且不提示；切回空場後重新整理是空場；離線模式（不設 `VITE_WS_URL`）也能切；手機橫向矮畫面（DevTools 模擬 812×375）按鈕與清單不被搖桿或動作列擋住；開「顯示效能資訊」記下演武場三種佈置的 draw call。
- [ ] **Step 9:** Commit：`演武場佈置：空場、足球、羽球三種外觀與切換介面`

---

### Task 5: 文件

**Files:**
- Modify: `CLAUDE.md`、`docs/BACKEND_TASKS.md`

- [ ] **Step 1:** `CLAUDE.md`：「場地與場景」補演武場（入口是山門、可走範圍、不烘焙、不可共用庭院材質、佈置在 `world/arena.ts` 只能加在尾端）；「網路協定」補 `arena` 擴充（比照 `fair`、`outfit` 那兩段的寫法）；「GameCore」補 `zoneViews`（加場景時加一筆）。
- [ ] **Step 2:** `docs/BACKEND_TASKS.md`：在 `fair` 那一節之後加 `arena` 訊息與 `ARENA` 場景（規則、補送、限速桶、測試名稱）。
- [ ] **Step 3:** Commit：`文件：演武場與 arena 訊息`
