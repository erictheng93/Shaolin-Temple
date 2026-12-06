# 搞笑稱號：設計與施工指示

記錄日期：2026-12-06。分工：使用者實作（前端、mock、Rust），Claude 給指示並稽核。

## 目的

玩家做了某件好笑或厲害的事累積到一定次數，就解鎖一個稱號，掛在頭上名字的上面，給同房的人看。每條稱號線分銅、銀、金三級，每級有自己的名字（例：小狗熊 → 大狗熊 → 瘋狂大狗熊）。

- 目標：好笑、看得見、會讓人想刷。
- 非目標（這一期）：排名表、進度條、跨伺服器重啟保存、離線模式的稱號、功德換成伺服器權威。
- 反目標：稱號可以被本機竄改（所以計數一定在伺服器）；名牌變胖到擋視線；為了稱號多加 draw call。

## 分兩期

| 期 | 內容 | 保存 |
|---|---|---|
| 一（本文件） | 伺服器在記憶體裡數、判級、廣播；名牌第三行；設定面板選稱號 | 跟著 `Player` 走：重新整理靠 `resumeToken` 接回時保留，玩家過了保留期被移除、或伺服器重啟就沒了（訪客與登入玩家相同） |
| 二（T10） | PostgreSQL：登入玩家以 `provider:sub` 為鍵存計數與選擇的稱號；同時把功德改成伺服器權威 | 登入玩家永久；訪客同一期 |

考慮過的做法：(A) 前端計數、像功德一樣本機權威——訪客會被 localStorage 永久保存（與需求相反）且可竄改，不採用；(B) 直接做 T10——資料表要等計數項目定案，先做一期可以先調門檻，不採用；(C) 本文件的兩期，採用。

## 稱號線

門檻是我的判斷：假設一般玩家一次玩 10～20 分鐘、偶爾回來，銅牌第一次玩就拿得到，金牌要刻意刷。數字放在共用資料裡，之後只改 JSON。

| 線 `track` | 計什麼（伺服器判定點） | 銅 | 銀 | 金 | 門檻 |
|---|---|---|---|---|---|
| `dodge` | 閃身中本來會被車撞飛（見下） | 閃身小沙彌 | 閃身羅漢 | 閃身大王 | 3／15／50 |
| `bear` | `bear_shake` 動作成功開始 | 小狗熊 | 大狗熊 | 瘋狂大狗熊 | 10／50／200 |
| `goal_left`／`goal_right` | 足球 `score` 的 `reason: "goal"` 且 `by` 是他（烏龍球 `by` 為空，不算） | 青銅左／右腳 | 白銀左／右腳 | 黃金左／右腳 | 1／5／20 |
| `bell` | `bell` 動作成功開始 | 撞鐘小沙彌 | 做一天和尚撞一天鐘 | 鐘樓怪僧 | 5／30／100 |
| `chant` | 誦經做完（見下） | 敲木魚 | 木魚敲到冒煙 | 功德無量 | 3／15／50 |
| `driver` | 他開的車撞飛別人 | 馬路新手 | 馬路三寶 | 碰碰車惡霸 | 3／15／50 |
| `pin` | 被車撞飛 | 保齡球瓶 | 人肉保齡球 | 不倒翁 | 3／15／50 |
| `struck` | `struck` 動作成功開始（被雷劈） | 被雷劈過 | 避雷針 | 雷公的老朋友 | 1／5／20 |
| `kicker` | 浪子踢球真的踢飛了人（`kick_forward` 找到目標） | 浪子 | 無影腳 | 佛山無影腳 | 3／15／50 |

- **左腳或右腳**：玩家第一次進球時伺服器隨機決定 `goal_left` 或 `goal_right`，記在 `Player.foot`，之後的進球都進同一條線。另一條線對他永遠是 0。
- **閃身**：`room/vehicles.rs` 撞飛迴圈裡 `pl.dodging(now)` 那一行，現在是直接 `continue`。改成：先判斷距離 `≤ hit_radius`（就是本來會撞飛），是的話記一次閃過，再 `continue`。同一次閃身（同一個 `flash_at`）對同一台車只算一次：`Player` 記 `dodged: Vec<(Instant, CarId)>` 或等效的小集合，`flash_at` 改變時清空。
- **誦經做完**：`chant` 開始時記 `chant_at = Some(now)`；收到 `chant_end` 就清成 `None`（提前起身不算）；room `tick` 裡 `chant_at` 已過 `CHANT_MS`（24 s，Rust 抄一份常數，旁註來源 `web/src/game/gameplay/modules/chant.ts`）就 +1 並清掉。做別的動作或離開場景時也清掉（不算）。
- 「成功開始」＝通過所有拒絕條件、真的廣播出去的那一次；重送去重（同 `reqId` 回舊 ack）不算。
- 計數上限夾到 `u32::MAX`，不溢位。

## 共用資料 `shared/titles.json`

```json
{
  "tracks": [
    { "id": "dodge",      "tiers": [3, 15, 50] },
    { "id": "bear",       "tiers": [10, 50, 200] },
    { "id": "goal_left",  "tiers": [1, 5, 20] },
    { "id": "goal_right", "tiers": [1, 5, 20] },
    { "id": "bell",       "tiers": [5, 30, 100] },
    { "id": "chant",      "tiers": [3, 15, 50] },
    { "id": "driver",     "tiers": [3, 15, 50] },
    { "id": "pin",        "tiers": [3, 15, 50] },
    { "id": "struck",     "tiers": [1, 5, 20] },
    { "id": "kicker",     "tiers": [3, 15, 50] }
  ]
}
```

- 只能加在尾端；Rust 用 `include_str!` 讀（照 `shared/vehicles.json` 的做法），前端與 mock 直接 import。
- 前端純函式 `world/titles.ts`：`tierOf(trackId, count) → 0..3`、`isTitleTrack(id)`；Rust 一份同義的。兩邊測試都讀這個 JSON，並各有一組 `count → tier` 的邊界測試（0、門檻−1、門檻）。

## 協定（向下相容擴充，不升版，照 `merit` 的做法）

稱號值在線上一律寫成 `{ "track": "bear", "tier": 2 }`；沒掛稱號就省略（或 `null`，見各訊息）。

| 方向 | 訊息 | 說明 |
|---|---|---|
| 上行 | `{t:'title', track: string \| null}` | 選要掛哪一條線（掛該線目前最高級），`null` 是不掛。伺服器驗證：`track` 必須是已知線且該玩家 tier ≥ 1，否則丟棄。與 `outfit`／`merit` 共用限速額度；與目前相同不廣播。不需 ack。 |
| 下行 | `{t:'title', id, track, tier}` 或 `{t:'title', id, track: null}` | 某人頭上的稱號變了。廣播給同房所有在線玩家（含本人、不分場景）。 |
| 下行（只給本人） | `{t:'titles', unlocked: { [track]: tier } }` | 自己解鎖的全部線與等級（只列 tier ≥ 1）。`welcome` 之後送一次，之後任何一條線升級時送完整的一份。 |
| 快照 | `PlayerSnapshot.title?: {track, tier}` | **`welcome` 不帶**（16 KB 上限，同 `merit`），`welcome` 之後對每位有掛稱號的玩家（含自己）各補送一則 `title`；`join` 帶。 |

- **自動掛**：升級時，若玩家沒有手動選過（`Player.title_manual == false`），伺服器自動改掛剛升級的那條線並廣播 `title`。玩家送過上行 `title`（含 `null`）之後就是手動，不再自動換；但他目前掛的那條線升級時仍要廣播新的 tier。
- 下行驗證寬鬆：`track` 不認得的照收、顯示時當沒掛（舊分頁遇到新稱號線不壞）；`tier` 只收 1～3 的整數，否則整則忽略。`titles.unlocked` 裡不認得的鍵略過。
- `resumeToken` 恢復：計數、`foot`、`title_manual`、目前掛的都保留。
- 固定資料 `server/tests/protocol-v6.json`：加 `title`（上下行）、`titles` 的有效與無效例子（未知線上行、tier 0／4／1.5、缺 `id`）。

## 前端

- **名牌**（`render/Nameplate.ts`）：有稱號時變三行：稱號（小一號字，銅 `#d9a066`、銀 `#d8dde3`、金 `#ffd54f`，加深色描邊確保在亮天空上可讀）、名字、功德。沒稱號維持兩行。換稱號或語言時重畫貼圖並立即釋放舊的（同現在的功德）。泡泡與 `HAT_LABEL_LIFT` 的升高要算進多出的一行。仍只顯示最近 12 人與本機玩家。
- **狀態**：`Players` 存每人的 `{track, tier}`（同 `outfit` 的對照路徑：`welcome`／`join`／`title`／`leave`）；自己的 `unlocked` 存在 GameCore，經 `UiState` 推給 Vue（只有內容改變才推）。
- **解鎖提示**：收到 `titles` 時和上一份比，某線 tier 上升就 toast「解鎖稱號：{name}」（`title.unlocked`），加一聲大磬（`daqing`）。`welcome` 後的第一份不提示。
- **設定面板**：「稱號」下拉選單：「不顯示」＋每條已解鎖線目前最高級的名字。選了送上行 `title`，**本機不先套用**，以伺服器回音為準（和 `arena` 一樣）。沒有任何解鎖時整區隱藏。
- **i18n**：`title.<track>.<1|2|3>` 共 30 個 key 加 `title.unlocked`、`settings.title`、`settings.titleNone`。四語都要補（i18n 測試會擋）；en 建議：Dodge Novice／Dodge Arhat／Dodge King、Little Bear／Big Bear／Crazy Big Bear、Bronze/Silver/Golden Left Foot（Right 同）、Bell Novice／A Monk Rings His Bell／Bell Tower Monk、Wood-Fish Tapper／Smoking Wood Fish／Boundless Merit、Learner Driver／Road Menace／Bumper Bully、Bowling Pin／Human Bowling Pin／Roly-Poly、Struck Once／Lightning Rod／Thunder God's Old Pal、Wanderer／Shadowless Kick／Shadowless Kick of Foshan。ja／vi 自行翻，保持好笑。
- **離線模式**：沒有稱號（非目標），設定面板那區隱藏。
- `NetworkClient.setTitle(track | null)`：已連線才送、斷線丟棄（不必像 `outfit` 記到 `hello`，因為伺服器保存選擇）。

## mock 伺服器

`web/scripts/mock-server.mjs` 實作同一套：讀同一份 `shared/titles.json` 與 `world/titles.ts`，在 mock 已有的事件點計數（動作成功開始、knock 的駕駛與被撞者、閃身閃車、足球進球、浪子踢球踢飛、誦經做完），訊息格式與時機和 Rust 相同。開發用：mock 支援環境變數 `MOCK_TITLES=fast`，所有門檻改成 1／2／3，方便手動測三級。

## 施工順序（每步一個 commit）

1. `shared/titles.json` ＋ `world/titles.ts`（前端純函式與測試）＋ Rust 同義模組與測試。
2. 協定：`protocol.ts` 型別、`encode`／`decode` 驗證；Rust `protocol.rs`；固定資料加 `title`／`titles` 例子，兩邊測試讀它。
3. Rust room：`Player` 加計數表（`[u32; N]` 依 JSON 順序）、`foot`、`title`、`title_manual`、`chant_at`、閃身去重；各判定點計數；升級時送 `titles` 給本人、自動掛時廣播 `title`；上行 `title` 處理；`welcome` 後補送；`join` 快照；resume 保留。room 測試：每條線至少一個「達門檻升級並廣播」，加上：重送去重不計數、提前起身的誦經不算、烏龍球不算、同一次閃身同一台車只算一次、手動選擇後不再自動換、未解鎖的上行被丟棄。
4. mock 伺服器同步。
5. 前端：`Players` 狀態、名牌第三行、解鎖 toast 與磬聲、設定面板、i18n。
6. 文件：CLAUDE.md「玩法」與「網路協定」各補一段、`docs/BACKEND_TASKS.md` 加「玩家稱號 `title`」一節，並在 T10 註記第二期要存的欄位（每條線的計數、`foot`、目前掛的與是否手動）。

## 驗收

- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`；`web/` 的 `npm run typecheck`、`npm test`、`npm run build`。
- 手動：`MOCK_TITLES=fast npm run mock -- 5` ＋兩個分頁：狗熊哆嗦毛三次看到三級依序出現並有 toast；另一個分頁看得到頭上的稱號；設定面板改選、選「不顯示」、再升級不會自動換回；重新整理後稱號還在；開車撞人兩邊各自解鎖 `driver`／`pin`；閃身閃過車解鎖 `dodge`。接正式 Rust 伺服器再跑一次同樣流程（門檻照正式值，可在測試用設定暫時調低）。

## 留給實作者決定

- Rust 計數表的型別與命名、閃身去重的資料結構。
- 名牌三行的確切字級與行距，只要不比現在的兩行寬。
- 解鎖 toast 的停留時間沿用現有 toast。
