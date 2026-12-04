# 功德與雷擊 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 玩家累積本機保存的功德（可加可減、最低 0），頭上顯示給所有人看；隨機暴雨中閃電劈中功德 0 的玩家，全場看得到。

**Architecture:** 功德權威在本機 `MeritLedger`（localStorage），照 `outfit` 的路線經協定轉送（hello／`merit`／快照）。天氣是伺服器時間的純函式（同 `skyClock`）。雷擊由被劈者本機判定，送隱藏動作 `struck`（動作清單尾端），各客戶端在 `actionPerformed` 播閃電、雷聲、觸電片段、焦黑與煙。

**Tech Stack:** TypeScript + Vue 3 + Three.js（web/）、Rust Axum（server/）、vitest、cargo test。

**Spec:** `docs/superpowers/specs/2026-12-04-merit-lightning-design.md`

## Global Constraints

- 說明、註解、文件用繁體中文；識別字用英文（AGENTS.md）。
- `MERIT_RULES = { bow: 1, prostrate: 3, chant: 5, incense: 3, bell: 1, hitPedestrian: -3 }`；`MERIT_MAX = 999_999`；下限 0。
- localStorage key `temple.merit`。
- 協定向下相容擴充，不升版；上行嚴格（0..=MERIT_MAX 整數），下行寬鬆（非負整數，超過夾到上限）。
- `struck` 只能加在 `ACTION_CODES`／`ACTIONS` 尾端。
- 新增字串補齊 zh-Hant／en／ja／vi（`i18n.test.ts`）。
- 雷擊效果沒雷時 0 draw call；焦黑以實例屬性完成，不增加 draw call。
- 後端 PR 須過 `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`；前端 `npm run typecheck`、`npm test`、`npm run build`。
- 提交只 stage 明確路徑；commit 訊息不加任何 Claude／AI 署名。

## Review Focus

1. localStorage 裡是垃圾值（`"abc"`、`-5`、`1e99`、不可用的 storage）→ 當 0（上限夾住），不丟例外。→ Task 1 測試。
2. 舊伺服器／舊分頁：快照沒有 `merit`、或收到超大值 → 顯示 0／夾到上限，不丟整則 welcome。→ Task 2 測試。
3. 被劈時正在誦經 → 先送 `chant_end` 再 `struck`，遠端不會留跪坐。→ Task 6 測試（模組測試裡斷言 `endAction` 先送）。
4. 自己的 `merit` 回音晚到不可覆蓋本機值（例如 5 → 6 時收到 5 的回音）。→ Task 5 測試。
5. 暴雨中切到殿內、上車、切背景 → 不排雷擊；回來後重新計時。→ Task 6 測試。

---

### Task 1: 功德規則與本機帳本

**Files:**
- Create: `web/src/game/world/merit.ts`、`web/src/game/world/merit.test.ts`
- Create: `web/src/game/core/merit.ts`、`web/src/game/core/merit.test.ts`

**Interfaces:**
- Produces（`world/merit.ts`，純函式，mock 也可匯入）：`MERIT_RULES`、`type MeritReason = keyof typeof MERIT_RULES`、`MERIT_MAX`、`applyMerit(v: number, delta: number): number`、`isMerit(v: unknown): v is number`（0..=MAX 的整數）、`clampMeritWire(v: unknown): number | null`（非負整數 → 夾到上限；否則 null）、`KNOCK_DRIVER_RADIUS = 2.0`、`isKnockDriver(car: {x:number;z:number} | null, knock: {x:number;z:number}): boolean`。
- Produces（`core/merit.ts`）：`class MeritLedger { constructor(storage?: Pick<Storage,'getItem'|'setItem'> | null); get value(): number; add(reason: MeritReason): number; onChange(cb: (v: number) => void): () => void }`。

- [ ] **Step 1: 失敗的測試**：`applyMerit(2, -3) === 0`、`applyMerit(MERIT_MAX, 5) === MERIT_MAX`；`isMerit` 拒絕 `-1`、`1.5`、`'3'`、`MERIT_MAX+1`；`clampMeritWire(1e9) === MERIT_MAX`、`clampMeritWire(-1) === null`；`isKnockDriver(null, …) === false`、距離 1.9 為 true、2.1 為 false。Ledger：storage 存 `'abc'`／`'-5'`／`'1e99'` → `value` 為 0／0／MERIT_MAX；`getItem` 丟例外 → 0；`add('bow')` 寫回 `'1'` 並呼叫 onChange；`add('hitPedestrian')` 從 1 變 0；值沒變（0 再扣）不呼叫 onChange。
- [ ] **Step 2:** `cd web && npx vitest run src/game/world/merit.test.ts src/game/core/merit.test.ts` → FAIL（模組不存在）。
- [ ] **Step 3:** 實作兩個檔；storage 預設 `globalThis.localStorage`，存取一律 try/catch。
- [ ] **Step 4:** 同指令 → PASS。
- [ ] **Step 5:** commit `web/src/game/world/merit*.ts web/src/game/core/merit*.ts`，訊息「加入功德規則與本機帳本」。

### Task 2: 前端協定、NetworkClient 與 mock 的 `merit`

**Files:**
- Modify: `web/src/game/net/protocol.ts`（hello、`ClientMessage`、`ServerMessage`、`PlayerSnapshot.merit?`、decode 驗證）
- Modify: `web/src/game/net/NetworkClient.ts`（`setMerit`、hello 帶上）
- Modify: `web/scripts/mock-server.mjs`（hello、`merit` 上行、快照、廣播、限速沿用 outfit 的 token）
- Modify: `server/tests/protocol-v6.json`（有效：`{t:'merit',merit:12}` 上行與 `{t:'merit',id:'p1',merit:12}` 下行、快照帶 merit；無效：`merit:-1`、`merit:1.5`、`merit:'3'`）
- Test: `web/src/game/net/net.test.ts` 或既有 protocol 測試檔、`NetworkClient.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `isMerit`、`clampMeritWire`、`MERIT_MAX`。
- Produces: `ClientMessage` 加 `{ t: 'merit'; merit: number }`、hello 加 `merit?: number`；`ServerMessage` 加 `{ t: 'merit'; id: string; merit: number }`（decode 後已夾到上限）；`PlayerSnapshot.merit?: number`（decode 後已夾）；`NetworkClient.setMerit(n: number): void`；`NetworkOptions.merit?: number`。

- [ ] **Step 1: 失敗的測試**：decode 下行 `merit` 1e9 → `merit === MERIT_MAX`；`-1` → null；快照沒有 merit 的 welcome 仍解得出；快照 merit 超大被夾而不是整則丟棄。NetworkClient：`setMerit(3)` 已連線時送出 `{t:'merit',merit:3}`；連續 `setMerit` 4 次在同一瞬間，被限速後只補送最後一個值；之後的 hello 帶 `merit`；斷線時不送。
- [ ] **Step 2:** `npx vitest run src/game/net` → FAIL。
- [ ] **Step 3:** 實作。限速沿用 outfit 的做法（`ChatLimiter` 突發 3、補 2 秒），**不做**確認重送（spec：下次變動或 hello 會帶最新值）。mock：`validMerit` 嚴格、與目前相同不廣播、resume 時 hello 帶的值為準並補廣播。
- [ ] **Step 4:** `npx vitest run src/game/net` 與 `npm test` → PASS（`protocol-fixtures.test.ts` 讀到新固定資料）。
- [ ] **Step 5:** commit 上述檔，「協定：功德 merit 的上下行與 mock」。

### Task 3: Rust 伺服器的 `merit`

**Files:**
- Modify: `server/src/protocol.rs`（`ClientMessage::Hello.merit: Option<Value>`、`ClientMessage::Merit { merit: Value }`、`ServerMessage::Merit { id, merit: u32 }`、`PlayerSnapshot.merit: u32`、`MERIT_MAX: u32 = 999_999`、`parse_merit(&Value) -> Option<u32>`）
- Modify: `server/src/connection.rs`、`server/src/room.rs`（join／resume／`set_merit`，照 `set_outfit`）、`server/src/rate_limit.rs`（`Merit` 用 outfit 的 bucket）、`server/src/metrics.rs`（訊息名 `merit`）
- Test: `server/src/protocol.rs` 測試、`server/src/room/tests.rs`

**Interfaces:**
- Consumes: Task 2 的固定資料。
- Produces: 與 Task 2 相同的線上格式。

- [ ] **Step 1: 失敗的測試**：`parse_merit` 接受 0、MERIT_MAX，拒絕 −1、MERIT_MAX+1、1.5、`"3"`；room：hello 帶 merit 7 → welcome 快照 merit 7、join 廣播帶 7；`merit` 訊息改值 → 全房廣播（含本人）；同值不廣播；resume 時 hello 帶不同值 → 採用並廣播；固定資料測試讀 `merit` 的有效／無效訊息。
- [ ] **Step 2:** `cd server && cargo test` → FAIL。
- [ ] **Step 3:** 實作，照 outfit 每一處。
- [ ] **Step 4:** `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test` → 全過。
- [ ] **Step 5:** commit `server/src/...` 變更檔，「伺服器：功德 merit 的驗證、保存與轉送」。

### Task 4: 動作 `struck`（清單尾端）

**Files:**
- Modify: `web/src/game/net/binaryFrame.ts`（`ACTION_CODES` 尾端加 `'struck'`）
- Modify: `server/src/world.rs`（`ACTIONS` 尾端加 `"struck"`，陣列長度 +1）
- Modify: `server/tests/protocol-v6-vectors.py` 與重新產生的 `server/tests/protocol-v6.json`（`binary.action.codes`）

- [ ] **Step 1:** 先只改 `ACTION_CODES`，跑 `npm test` → 固定資料比對 FAIL。
- [ ] **Step 2:** 改產生腳本並重跑（`python server/tests/protocol-v6-vectors.py`，依腳本檔頭的用法），改 `world.rs`。
- [ ] **Step 3:** `npm test` 與 `cargo test` → PASS。
- [ ] **Step 4:** commit，「動作清單尾端加入 struck」。

### Task 5: 功德接上遊戲（帳本、加減、頭上與 HUD 顯示）

**Files:**
- Modify: `web/src/game/gameplay/types.ts`（`GameplayApi.merit: { value(): number; add(reason: MeritReason): void; onChange(cb: (v: number) => void): () => void }`）
- Modify: `web/src/game/gameplay/modules/worship.ts`（`counted` 換成各自的 `api.merit.add('bow'|…)`；敲鐘在 `bell.ts` 的 onConfirmed 加 `api.merit.add('bell')`；`setStat` 移除）、`modules/chant.ts`（傳入的 callback 照舊，worship 傳 `() => api.merit.add('chant')`）
- Modify: `web/src/game/gameplay/modules/testHarness.ts`（假 merit）
- Modify: `web/src/game/GameCore.ts`（建立 `MeritLedger`；`onChange` → `players.setMerit(null, v)`、`net.setMerit(v)`、`setStat('merit','stat.merit',v)`；hello 帶初值；`merit` 下行：自己 id 忽略、遠端 `players.setMerit(id, v)`；welcome／join 快照套用；`onKnock` 在別人被撞時以 `isKnockDriver(本機車輛位置, m)` 判斷後 `add('hitPedestrian')`）
- Modify: `web/src/game/world/Players.ts`（`setMerit(id: string | null, merit: number): void`，存在玩家上並更新名牌）
- Modify: `web/src/game/render/Nameplate.ts`（`set(name: string, merit?: number)` → 兩行；merit 為 0 時第二行 `#d0605a`；語言切換時 `refresh()` 重畫）
- Modify: `web/src/i18n/*.ts`：`stat.merit`（功德／Merit／功徳／Công đức）、`nameplate.merit`（「功德 {n}」／"Merit {n}"／「功徳 {n}」／"Công đức {n}"），刪 `stat.worship`
- Test: `worship.test.ts`、`world/Players` 相關測試、`Nameplate` 若有測試

**Interfaces:**
- Consumes: Task 1（Ledger、規則、`isKnockDriver`）、Task 2（`setMerit`、下行訊息、`PlayerSnapshot.merit`）。
- Produces: `GameplayApi.merit`（Task 6 用 `value()` 與 `onChange`）。

- [ ] **Step 1: 失敗的測試**：worship 模組測試：合十 confirmed → `merit.add('bow')`，跪拜 → `'prostrate'`，上香 → `'incense'`，誦經 → `'chant'`，敲鐘 → `'bell'`；不再有 `worship.count` stat。GameCore 的回音規則以小的純函式測（`shouldApplyMeritEcho(selfId, msgId)` 放在 `core/merit.ts`）：自己的回音 false。
- [ ] **Step 2:** `npx vitest run src/game/gameplay src/game/core/merit.test.ts` → FAIL。
- [ ] **Step 3:** 實作上述接線。名牌第二行字級約為第一行 75%，整張貼圖高度跟著變，`setY` 與泡泡升高一行（`Players` 裡泡泡的高度常數加第二行的高度）。
- [ ] **Step 4:** `npm run typecheck && npm test` → PASS。
- [ ] **Step 5:** 瀏覽器：`npm run mock` ＋ `npm run dev` 兩個分頁，合十後兩邊名牌數字都變、重新整理後保留、上方列顯示「功德 N」；開車撞 mock 機器人後扣 3、到 0 變暗紅。
- [ ] **Step 6:** commit，「功德接上參拜、撞人扣分與頭上名牌」。

### Task 6: 天氣與雷擊

**Files:**
- Create: `web/src/game/core/weather.ts`、`weather.test.ts`
- Create: `web/src/game/render/Lightning.ts`（閃電本體與頭上黑煙，GameCore 擁有並 dispose）
- Create: `web/src/game/render/Rain.ts`（雨絲，GameCore 擁有並 dispose；`setLevel(level: number, cap: number)`、`update(timeSec: number, camera: THREE.Camera)`；cap 依畫質 省電 400／標準 900／高 1800，AdaptiveQuality 降級減半；level 0 時從場景移除；只在戶外場景）
- Create: `web/src/game/gameplay/modules/lightning.ts`、`lightning.test.ts`；登記於 `modules/index.ts`
- Modify: `web/src/game/render/SceneRenderer.ts`（`setStorm(level: number, flash: number)`，乘在 `setDaylight` 結果上，只在戶外）
- Modify: `web/src/game/render/AvatarFactory.ts`（實例屬性 `soot` 0～1：body 與 skin 的底色乘 `1 − 0.8·soot`，臉的五官不壓）、`world/Players.ts`（`setSoot(id: string | null, until: number)`，每幀算出 soot）
- Modify: `web/src/game/audio/AudioManager.ts`（`synthesizeThunder(ctx, near: boolean)`；`setStorm(level)` 加風雨環境音）
- Modify: `web/src/game/gameplay/types.ts`（`GameplayApi.trigger(actionId: string): void`：觸發已註冊的動作（含 hidden），會先 `interruptLocal()` 再 `beginAction`；開車或場景切換中不做事；`GameplayApi.weather(): { level: number; outdoor: boolean; riding: boolean; visible: boolean }`；`GameplayApi.scene.lightning(playerId: string, startedAt: number): void`）
- Modify: `web/src/game/core/approachFlow.ts`（`APPROACH_CANCELS` 加 `'struck'`），`GameCore.ts` 在 `trigger('struck')` 路徑呼叫 `this.approach.cancel('struck')`
- Modify: i18n：`toast.struck`（「功德為零，天打雷劈。多行善事吧」等四語）

**Interfaces:**
- Consumes: Task 4（`struck` 動作碼）、Task 5（`api.merit.value()`）。
- Produces（`core/weather.ts`）：`STORM_CHANCE = 0.4`、`STORM_MS = 180_000`、`STORM_RAMP_MS = 20_000`、`storm(serverNow: number): number`（0..1）、`flashesBetween(t0: number, t1: number): number[]`（暴雨中每 6～18 秒一道、全房一致、依時間雜湊）、`flashIntensity(serverNow: number): number`（0..1，閃白 2 下約 300 ms）；網址 `?storm=1` 強制 level 1（讀取放在 GameCore，不放純函式）。
- Produces（`modules/lightning.ts`）：`STRUCK_MS = 2500`、`STRIKE_FIRST_MS = [8_000, 30_000]`、`STRIKE_GAP_MS = [45_000, 90_000]`、`struckClip: ClipFn`；動作 `{ id: 'struck', hidden: true, locksMovement: true, durationMs: STRUCK_MS, cooldownMs: 30_000, animation: 'struck', sound: 'thunderNear' }`。

- [ ] **Step 1: 失敗的測試（weather）**：同一 `serverNow` 兩次呼叫結果相同；掃描 200 個遊戲日，有暴雨的日數比例在 0.3～0.5；暴雨中 `storm` 在漸變後 = 1、暴雨外 = 0；`flashesBetween` 只回傳暴雨中的時刻、相鄰間隔在 6～18 秒。
- [ ] **Step 2: 失敗的測試（lightning 模組，用 testHarness 加假的 `weather`／`merit`／`trigger` 與假計時器）**：level 1、戶外、功德 0 → 30 秒內 `trigger('struck')` 恰好一次，下一次在 45～90 秒後；功德 1 → 不觸發；`outdoor: false`、`riding: true`、`visible: false` 任一成立 → 不觸發，恢復後重新計時（從 8～30 秒起算）；`actionPerformed` 的 `struck` → `scene.lightning(playerId, startedAt)` 被呼叫、自己被劈時另有 toast；uninstall 清掉所有計時器（`vi.getTimerCount() === 0`）。正在誦經被劈 → GameCore 端以 `trigger` 先送 `chant_end`（以 `gameCoreWiring.test.ts` 的原始碼檢查：`trigger` 內有 `interruptLocal()`，且 `approach.cancel('struck')` 存在）。
- [ ] **Step 3:** `npx vitest run src/game/core/weather.test.ts src/game/gameplay/modules/lightning.test.ts src/game/core` → FAIL。
- [ ] **Step 4: 實作 weather 與模組**。暴雨的日判定：`hash(floor(serverNow / DAY_MS)) < STORM_CHANCE`，開始時刻同一雜湊的另一部分決定、落在當天範圍內。模組以每秒輪詢 `api.weather()` 決定開始／停止計時（不用每幀）。
- [ ] **Step 5: 實作畫面與聲音**。`Lightning.ts`：每道閃電從 (x, 40, z) 落到頭頂，由種子產生 10～14 段鋸齒＋1～2 條分叉，合成一個 `BufferGeometry`（亮白核心＋淡藍外暈兩層），`AdditiveBlending`、`depthWrite: false`、`toneMapped: false`，0～250 ms 閃 2 下後隱藏並釋放幾何；1200～2500 ms 頭頂 3 縷黑煙（Sprite，與香煙同做法，自己的材質）；沒有進行中的效果時 mesh 不在場景。`setStorm` 暗化：曝光 ×(1−0.55·level)、霧往 `#5a5f66` lerp、rayleigh ×(1−0.7·level)、太陽光色往灰；`flash` 時曝光瞬間 ×(1+2·flash)。被劈當下 `flash = 1`；本機被劈加 300 ms 鏡頭震動。遠處閃電只閃光加 1～3 秒後的悶雷，殿內只有悶雷（低通，同殿內鐘聲）。`struckClip`：0～0.48 進度全身僵直、`rotation.z` 高頻抖動（約 30 Hz）、`FACE_DIZZY`；0.48 起壓扁坐倒再慢慢起身。焦黑：`setSoot(id, startedAt + 10_000)`，最後 2 秒線性恢復。
- [ ] **Step 6:** `npm run typecheck && npm test && npm run build` → PASS。
- [ ] **Step 7: 瀏覽器**：`npm run mock` ＋ 兩分頁開 `?storm=1`；A 功德 0、B 有功德：天變暗、遠處閃光與悶雷；A 在 30 秒內被劈，A 與 B 都看到閃電落在 A 身上、A 觸電坐倒、焦黑、冒煙，B 的畫面沒有殘留的跪坐；A 進殿內就不再被劈、殿內不下雨；戶外雨絲隨暴雨漸強漸弱、斜落、跟著鏡頭不露出方塊邊界；效能面板確認下雨時只多 1 個 draw call、確認沒雷時 draw call 與改動前相同。
- [ ] **Step 8:** commit，「隨機暴雨與天打雷劈功德為零的玩家」。

### Task 7: 文件

**Files:**
- Modify: `CLAUDE.md`（「狀態」的玩法、「網路協定」的 merit、「架構」加功德與天氣一段；`stat.worship` 相關描述改掉）
- Modify: `docs/BACKEND_TASKS.md`（merit 擴充、`struck` 動作；T10 註記功德目前是客戶端權威）

- [ ] **Step 1:** 改文件，內容照 spec 與實作結果，只寫事實。
- [ ] **Step 2:** commit，「文件：功德與雷擊」。
