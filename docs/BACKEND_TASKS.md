# 後端任務清單

記錄日期：2026-11-06。分工自 2026-11-12 起改為 Claude 實作並自行依「驗收標準」驗證（T1～T3 由使用者實作、Claude 稽核）。

每個任務依「驗收標準」逐項驗證，並保留「交付證據」中列出的輸出。

## 共通約定

- 位置：`server/`（單一 crate，`Cargo.lock` 提交）。工具鏈以 `rust-toolchain.toml` 固定為 1.95.0（本機已安裝版本）。
- 框架：Axum 0.8（決策理由見 [TECH_STACK.md](TECH_STACK.md#後端axum)）。起始依賴：`axum 0.8.9`（啟用 `ws`）、`tokio 1.54`、`tower-http 0.7`、`tracing 0.1`、`tracing-subscriber 0.3`、`serde 1`、`serde_json 1`。新增其他依賴需在 PR 說明理由。
- 協定以前端 [`web/src/game/net/protocol.ts`](../web/src/game/net/protocol.ts) 為準；伺服器行為參考 [`web/scripts/mock-server.mjs`](../web/scripts/mock-server.mjs)。要改協定時先提出，前端與後端同一個 PR 修改。
- 時間：`serverTime`、`startedAt` 一律為 Unix epoch 毫秒；`pong.ts` 原樣回傳客戶端送來的值。
- 單一房間上限 **50 人**，以設定值 `ROOM_CAPACITY` 提供，預設 50，可設定範圍 1～50（`MAX_ROOM_CAPACITY`）。`welcome` 以單則訊息帶整房快照，必須放得進 16 KB（`MAX_MESSAGE_BYTES`），要放寬須先改成分段快照並同步調整前端 `decode()` 與寫入緩衝上限。
- 場景（zone）：每位玩家屬於一個場景（目前 `courtyard`、`hall`），定義與出入口範圍見 [`web/src/game/world/zones.ts`](../web/src/game/world/zones.ts)。同房間的玩家在不同場景時互相看不到。
- 每個 PR 必須通過：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`。
- 不使用 `unwrap()`／`expect()` 處理來自網路的資料；客戶端輸入一律視為不可信。
- 禁止所有玩家共用一把全域 `Mutex`（AGENTS.md）。

## 優先級總覽

| 任務 | 優先級 | 依賴 | 內容 |
| --- | --- | --- | --- |
| T1 | P0 | — | 專案骨架、健康檢查、正常關機、CI、Dockerfile |
| T2 | P0 | T1 | WebSocket 端點與協定 v1 編解碼、握手 |
| T3 | P0 | T2 | 房間 actor、分房、加入／離開、快照 |
| T4 | P0 | T3 | 位置與動作：驗證、速率限制、去重確認（已完成 2026-11-12） |
| T5 | P0 | T3 | 廣播 tick、批次位置、每連線佇列上限與慢速接收者（已完成 2026-11-12） |
| T6 | P0 | T3 | 斷線恢復（resumeToken）（已完成 2026-11-12） |
| T7 | P0 | T5 | 指標、負載測試工具、流量報告（已完成 2026-11-12） |
| T8 | P1 | T7 | 二進位編碼與座標量化（已完成 2026-11-15；action 二進位幀 2026-11-16） |
| T9 | P1 | T7 | 部署到 Dokploy、正式環境壓測 |
| T10 | P2 | 玩法定案 | PostgreSQL、身分、持久化計數 |

---

## T1 專案骨架（P0）

**目標**：可建置、可測試、可容器化、可優雅關閉的最小伺服器。

範圍：
- `server/` crate；`rust-toolchain.toml`；`main.rs` 只做組裝，邏輯放模組。
- 設定由環境變數讀取並集中在 `Config`：`PORT`（預設 8080）、`ALLOWED_ORIGINS`（逗號分隔）、`ROOM_CAPACITY`（預設 50）、`RUST_LOG`。設定錯誤時啟動失敗並印出原因。
- `GET /healthz` 回 200 與純文字 `ok`。
- 收到 SIGTERM／Ctrl+C 時停止接受新連線，5 秒內結束。
- `tracing` 結構化日誌。
- `.github/workflows/server.yml`：路徑過濾 `server/**`，執行 fmt、clippy、test 與 Docker 建置（內含 `cargo build --release`）。
- `server/Dockerfile`：多階段建置，執行階段使用精簡映像、非 root 使用者，只包含二進位檔。

驗收標準：
1. 三項檢查與 release 建置在 CI 通過。
2. `curl -i localhost:8080/healthz` 回 `200 ok`。
3. 執行中送出 Ctrl+C，程序在 5 秒內結束且結束碼為 0。
4. `docker build` 成功，`docker run` 後 healthz 可用；`docker image ls` 顯示映像大小。
5. `PORT=abc` 時啟動失敗並顯示可讀的錯誤。

交付證據：CI 連結或本機三項檢查輸出、上述 curl／docker 指令輸出、映像大小。

---

## T2 WebSocket 端點與協定 v1（P0）

**目標**：`GET /ws` 升級 WebSocket，完整收發 `protocol.ts` 定義的所有訊息類型。

範圍：
- 訊息型別用 `#[serde(tag = "t")]` 列舉，欄位名稱與前端完全一致（含 `moves` 的陣列格式 `[id, x, z, heading, 0|1]`）。
- 單則訊息上限 16 KiB（`MAX_MESSAGE_BYTES`），超過即關閉連線（close code 1009）。只接受文字訊息。
- 檢查 `Origin` 是否在 `ALLOWED_ORIGINS`（本機開發允許 `http://localhost:5173`）。設定值讀取時正規化成瀏覽器 Origin 格式（小寫、去結尾斜線、省略預設埠），避免 `https://example.com/` 這類寫法讓所有連線被拒。
- 字串欄位上限（UTF-8 bytes）：`reqId`／`resumeToken` 128、動作 `id`／`zone` 32、名稱原始字串 256；超過視為無效訊息。
- 握手後 90 秒（`DEFAULT_IDLE_TIMEOUT`）沒有收到任何資料即以 1001 關閉。前端每 20 秒送心跳；取 90 秒是因為 Chrome 會把背景分頁計時器節流到約每分鐘一次。
- 連線後 5 秒內必須收到 `hello`，否則關閉；`hello.v` 不等於 1 時回 `error`（code `unsupported_version`）後關閉。（T8 起協定版本為 2，見 T8。）
- 名稱清理：去除前後空白與控制字元，長度 1～16 個字元（以 Unicode 字元計），空白時改為「訪客」。
- 無法解析的訊息：忽略並計數，不關閉連線；同一連線 10 秒內超過 20 則無效訊息才關閉（close code 1008）。

驗收標準：
1. 單元測試：每種訊息類型序列化結果與前端 `decode()` 接受的 JSON 一致（以前端測試中的範例字串為固定測試資料）。
2. 測試：17 KiB 訊息導致關閉；非白名單 Origin 被拒；5 秒未 hello 被關閉；`v: 2` 收到 `error`。
3. 名稱清理的測試涵蓋：全形空白、換行、表情符號、17 字元輸入。

交付證據：`cargo test` 輸出與新增測試清單。

---

## T3 房間 actor 與分房（P0）

**目標**：每個房間是一個獨立的 tokio task，擁有自己的玩家狀態；連線透過 channel 與房間溝通。

範圍：
- `Room` task 持有 `HashMap<PlayerId, Player>`，只在自己的 task 內修改，不加鎖。連線送 `RoomCommand`（Join／Leave／Move／Action…）給房間；房間經由每條連線的發送佇列回傳訊息。
- 房間登記表（lobby）負責分配：找第一個人數 < `ROOM_CAPACITY` 的房間，沒有就建立新房間。登記表可以是單一 actor 或分片結構，但不得在每則遊戲訊息的路徑上取得全域鎖。
- 房間清空 60 秒後關閉 task 並從登記表移除。
- 加入：回 `welcome`（含 `selfId`、`room`、`resumeToken`、`serverTime`、全房快照），並對其他人廣播 `join`。
- 離開或斷線：廣播 `leave`（T6 完成後改為寬限期結束才廣播）。
- 玩家 ID 由伺服器產生，不可由客戶端指定。
- 出生點：`x ∈ [-2, 2]`、`z = 11`、`heading = π`、`zone = "courtyard"`（與前端 `SPAWN` 一致）。快照的每位玩家都要帶 `zone`。

驗收標準：
1. 整合測試（以 `tokio-tungstenite` 或同等客戶端）：51 個連線加入後，前 50 人在房間 A、第 51 人在新房間 B；各自的 `welcome.players` 長度正確。
2. 一人離開時，同房其他人都收到 `leave`；不同房的人收不到。
3. 程式碼中沒有涵蓋所有玩家的 `Mutex`／`RwLock`。
4. 前端（`VITE_WS_URL` 指向本伺服器）可進入、看到其他分頁的玩家，在線人數正確。

交付證據：測試輸出、兩個瀏覽器分頁互相看見的截圖。

---

## 協定增修（2026-11-12，T4～T6 一併實作）

### 庭院掃帚（v6）

上行 `{t:"broom", op}` 可在工具間領取（`"take"`）、歸還（`"return"`），或在庭院丟棄（`"drop"`）、交給另一人（`{"give":"玩家 ID"}`）。成功時全房收到 `{t:"broom", id, held}`，交接另帶 `to`。操作條件不符時只向發送者回 `broom_unavailable`。加入與重連的玩家快照以 `broom:true` 表示持有，省略代表空手。距離與限速見 [技術選型的庭院工具章節](TECH_STACK.md#庭院工具)。

協定仍是版本 1 的草案，直接修改，不升版號。共用固定資料 `server/tests/protocol-v1.json` 已改為下列格式，前端（`protocol-fixtures.test.ts`）與後端（`tests/protocol.rs`）都以它為準。

1. **房內短編號 `n`**：`PlayerSnapshot` 新增必填欄位 `n`（整數 0～65535；T8 起縮為 0～127，見 T8）。玩家加入房間時由伺服器指派，同一房間內所有「目前在名單上」的玩家（含斷線保留期間的玩家）彼此不重複；玩家離開後編號可回收給之後加入的人。斷線恢復（T6）沿用原編號。
2. **`moves` 改用短編號**：`MoveTuple` 為 `[n, x, z, heading, moving]`，第一個元素由字串 id 改為 `n`。`leave`、`zone`、`action`、`join` 仍用字串 id。客戶端以 `welcome`／`join` 建立 `n → 玩家` 的對照，`leave` 時移除；收到對照不到的 `n` 直接忽略。
3. **新訊息 `sync`**：`{ t: "sync", m: MoveTuple[] }`，格式與 `moves` 相同，語意是「整批位置校正」：客戶端對其中的玩家直接套用位置、面向與移動狀態，不做插值。筆數上限同 `MAX_MOVES_PER_MESSAGE`。伺服器在兩種情況送出，內容都是「收件人目前所在場景的所有其他玩家」：
   - 收件人切換場景成功後：先對同房所有人廣播 `zone`，再對切換者送一則 `sync`。
   - 收件人的 `moves` 曾因發送佇列已滿被丟棄：之後第一個放得進佇列的 tick 改送 `sync`（取代該 tick 的 `moves`），成功後才恢復送增量的 `moves`。`sync` 與 `moves` 一樣可丟棄，丟棄時下個 tick 再試。
4. **依場景過濾**（原本就在 T5 範圍）：`moves`、`sync`、`action` 只送給同場景的玩家；`zone`、`join`、`leave` 送給同房所有人。例外（2026-11-22）：在庭院敲鐘（`bell`）的 `action` 送給同房所有場景的其他在線玩家，讓殿內也聽得到鐘聲（`world::action_heard_everywhere`）；在殿內送出的 `bell` 仍只送同場景。
5. **伺服器端停止看門狗**：玩家最後一則位置訊息是 `move`（移動中）且超過 1 秒沒有新的位置訊息時，伺服器視為停止，在下一個 tick 廣播該玩家 `moving: 0`。斷線進入保留期（T6）時同樣立即視為停止並廣播一次。
6. **前端行為（不改訊息格式）**：上行 `move`／`stop` 的 `x`、`z`、`heading` 四捨五入到 0.01；切到背景時若正在移動，先送一則 `stop`；重連的退避計數在收到 `welcome` 才歸零；收到 `error` code `unsupported_version` 後不再重連；close code 1013 或 1008 的下一次重連至少等 5 秒。

### T4～T6 完成紀錄（2026-11-12）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（53 個測試）通過。另以兩個 WebSocket 客戶端對 release 版伺服器做端對端檢查（短編號、`moves`、動作去重、場景切換與 `sync`、場景過濾、斷線恢復、token 單次使用），並以前端連上真後端確認連線、人數、動作確認與其他玩家顯示正常。

已知限制與實作決定：

- 位置驗證（2026-11-13 改版）：
  - **移動額度**：每位玩家有一份額度（公尺），以 4.8 m/s（移動速度 3.2 × 1.5）累積、依移動距離扣除，上限 9.6 公尺（2 秒份，等於正常速度走 3 秒）；加入、切換場景、恢復連線後從 1 公尺起算。距離超出額度即拒絕。額度不會因為等待而超過上限，所以不能存起來瞬移。
  - **障礙物**：從伺服器上的位置到新位置的直線若穿過障礙物（`src/world.rs` 各場景的 `obstacles`，數值抄自前端並含角色半徑，檢查時內縮 0.1 公尺）即拒絕。
  - **拒絕時校正本人**：伺服器維持原位置，並送一則只含本人短編號的 `sync` 給本人（最多每 300 ms 一則）；前端收到後回到該位置並取消進行中的移動。
  - **速率限制丟棄時保留最新位置**：連線層保留最新一則被丟棄的 `move`／`stop`，約 70 ms 後有額度時補送，卡頓後停下的玩家不會停在舊位置。
  - 實測（本機迴路、兩個連線、訊息扣住後一次送出來模擬卡頓，不是真實行動網路）：正常走、頂著邊界走、卡 0.3～4 秒後繼續走或立刻停下，其他人看到的位置都在 0.3 秒內對齊，本人被校正 0 次。
  - 代價：卡頓期間走超過 9.6 公尺（約 3 秒以上都在走），或卡頓期間繞過障礙物的正常玩家，恢復時會被拉回卡頓前的位置。上限 `BUDGET_CAP` 是實作時選的值，尚未以真實網路資料調整。
  - 未涵蓋：伺服器不模擬逐步移動，只檢查「直線是否穿過障礙物」；以小步繞行的路徑一律接受。
- 速率限制是 token bucket：`move`／`stop` 突發量 3、`action` 突發量 3（誦經剛開始就按別的動作會連送 chant、chant_end、新動作三則）、全部訊息突發量 30；超出的訊息直接丟棄，被丟棄的 `action` 不會收到 `ack`（前端以逾時處理）。
- `reqId` 去重快取放在玩家身上而不是連線上，斷線恢復後重送仍會去重。
- T5 驗收 2 的「記憶體不持續成長」只驗證了佇列有上限且慢速連線會被關閉，沒有量 RSS。T6 驗收 4（手動測試瀏覽器離線再上線）尚未執行。

---

## T4 位置、動作與輸入驗證（P0）

**目標**：伺服器持有權威位置，拒絕不合理的輸入；需確認的動作具冪等性。

範圍：
- 位置：`move`／`stop` 的座標必須在場地邊界內（`WORLD_BOUNDS`：x −19～19、z −19～18），且與上次接受的位置相比，移動距離不超過 `3.2 m/s × 經過時間 × 1.5 + 0.5 m`。不合格時夾回合法位置並在下一個 tick 廣播校正後的位置。`heading` 正規化到 −π～π。
- 速率限制（每連線 token bucket）：`move`／`stop` 每秒最多 15 則，`action` 每秒最多 2 則，全部訊息每秒最多 30 則。超出的訊息丟棄並計數；連續 5 秒超出則關閉（1008）。
- 動作：`id` 必須在伺服器的允許清單內（以常數提供；2026-11-15 起為參拜玩法的 `bow`、`prostrate`、`incense`、`bell`，原示範用的 `bowl` 移除）。回 `ack { reqId, ok, reason? }`。同一連線最近 64 個 `reqId` 的結果需快取，重送時回同一個 ack、不重複廣播。成功時對同房其他人廣播 `action { playerId, id, startedAt }`。
- `data` 欄位暫時只接受空物件或省略，其他一律 `ok: false, reason: "unsupported_data"`。
- 場景切換 `zone`：`zone` 必須是已知場景，且玩家最後被接受的位置在目前場景某個出入口範圍內（容許 0.5 公尺誤差），目標場景必須等於該出入口的 `to`。通過後位置改為伺服器端的出入口落點（不採用客戶端送來的座標），對同房所有人廣播 `zone { id, zone, x, z, heading }`。不通過時回 `error`（code `invalid_zone`）並維持原場景。各場景的位置驗證改用該場景的邊界。

驗收標準：
1. 測試：越界座標被夾回；一次跳 10 公尺被拒；每秒 30 則 move 只有約 15 則生效。
2. 測試：同一 `reqId` 送兩次，只廣播一次、兩次都收到相同的 ack。
4. 測試：站在殿門出入口送 `zone: "hall"` 成功且位置變成殿內落點；站在庭院中央送則收到 `invalid_zone`。
3. 測試：未知動作回 `ok: false`。
5. 容量：快照裡的 `zone` 與 `action.id` 只能來自已知場景與動作允許清單，不得存入客戶端送來的任意字串。50 人滿房的 `welcome` 只有在這個前提下才放得進 16 KB（任意 32 bytes 字串時約 17 KB）。`room.rs` 的 `full_room_welcome_fits_message_limit` 須改為取場景清單與動作允許清單中最長的名稱來組快照，不再寫死 `"courtyard"`、`"bowl"`。

交付證據：測試輸出。

---

## T5 廣播 tick、批次位置與背壓（P0）

**目標**：控制每位玩家的接收量，慢速接收者不能拖累房間或耗盡記憶體。

範圍：
- 房間 tick 預設 10 Hz（設定值 `TICK_HZ`）。tick 內只送「本 tick 有變動」的玩家，合併成一則 `moves`；座標與 heading 四捨五入到 0.01。靜止的玩家完全不送。
- 依場景過濾：`moves` 與 `action` 只送給同場景的玩家（`zone`、`join`、`leave` 送給同房所有人，讓客戶端維持名單）；庭院的 `bell` 例外，送給所有場景（見上方第 4 點）。
- 停下時送一次 `moving: 0`，之後不再重送。
- 每條連線的發送佇列有上限（預設 128 則，容納滿房補送的 50 則功德、50 則稱號及入房狀態）。佇列滿時：
  - `moves` 可丟棄（下一個 tick 會有更新的位置）。
  - `welcome`／`join`／`leave`／`ack`／`action` 不可丟棄；若這些也放不進去，判定為慢速接收者並關閉連線（close code 1013）。
- 房間 task 不能因為任何單一連線的寫入而阻塞（只用 `try_send`）。

驗收標準：
1. 測試：50 人房、只有 1 人移動時，其他人每 tick 最多收到 1 則 `moves` 且只含 1 筆。
4. 測試：殿內玩家移動時，庭院玩家收不到該玩家的 `moves`。
2. 測試：一個客戶端完全不讀取，房間內其他人的 tick 間隔不受影響（量測 10 秒內 tick 數），該客戶端最終被關閉且伺服器記憶體不持續成長。
3. 停止移動後 1 秒內只收到一次 `moving: 0`。

交付證據：測試輸出；慢速接收者測試前後的 RSS。

---

## T6 斷線恢復（P0）

**目標**：短暫斷線（切網路、進電梯）後回到同一個房間、同一個身分與位置，其他人看不到離開再加入。

範圍：
- `resumeToken` 為隨機 128 位元以上的不可猜測值，不得等於或可推導出玩家 ID。
- 斷線後保留玩家 30 秒（`RESUME_GRACE_SECONDS`），期間不廣播 `leave`；位置停止更新。
- `hello.resumeToken` 有效且未過期時，恢復原 ID、房間與位置，回新的 `welcome`（新 token）；無效或過期時視為新玩家。
- 同一 token 只能使用一次；舊連線若仍存在，以新連線取代並關閉舊的。

驗收標準：
1. 測試：斷線 5 秒內重連，`selfId` 相同、房間相同、其他人沒有收到 `leave`／`join`。
2. 測試：斷線 31 秒後重連得到新 ID，其他人在第 30 秒收到 `leave`。
3. 測試：同一 token 第二次使用失敗。
4. 手動：前端開啟中重啟伺服器以外的情境（例如瀏覽器切離線再上線），角色不消失。

交付證據：測試輸出。

---

## T7 指標、負載測試與流量報告（P0）

**目標**：用數字回答「每位玩家每秒用多少流量」與「這台主機撐多少人」。

範圍：
- `GET /metrics`（Prometheus 文字格式，可由 `METRICS_TOKEN` 保護）：連線數、房間數、各房人數分布、每秒收送訊息數、出站 bytes、丟棄的 `moves` 數、因慢速接收被關閉的連線數、tick 處理時間。
- 負載工具 `server/loadtest`（獨立 binary）：參數為連線數、移動中比例、執行秒數；每個模擬玩家依前端行為送 `move`（10 Hz）與偶發 `action`；輸出每連線平均接收 bytes/s、訊息/s、p50／p99 tick 間隔。
- 負載工具在另一台機器或至少另一個程序執行，不與伺服器共用資源判斷。

驗收標準與報告內容（寫入 `docs/` 的量測紀錄）：
1. 情境：50／200／500 連線 × 移動比例 10%／50%，每個情境至少 60 秒。
2. 每個情境記錄：每連線接收 bytes/s、伺服器 CPU、RSS、出站總頻寬、丟棄數。
3. 與預算比較：每人每秒 150～460 bytes（見 TECH_STACK 流量算例）。
4. 前端參考值：mock 伺服器 50 人、約半數移動時，每位玩家約 6.1 KB/s、12 則/s（JSON）。

交付證據：報告文件與原始輸出。

### T7 完成紀錄（2026-11-12）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test` 通過。報告：[LOAD_TEST_2026-11-12.md](LOAD_TEST_2026-11-12.md)（6 個情境、各 60 秒、原始 JSON 輸出）。

- `GET /metrics`（`src/metrics.rs`）：全部 atomic 計數；`METRICS_TOKEN` 設定時須帶 Bearer 權杖，未設定為開放。
- 負載工具為同 crate 的 `src/bin/loadtest.rs`（`cargo build --release` 一併產生 `target/release/loadtest`），不新增依賴（`futures-util` 由 dev-dependency 改為一般依賴，原本就在 `Cargo.lock`）。
- 結論：JSON 協定下每連線接收 1.5 KB/s（10% 移動）～5.8 KB/s（50% 移動），超出 150～460 bytes/s 預算 3.3～38.8 倍，95% 以上是 `moves`；詳見報告。
- 未做到：量測在同一台 Windows 開發機的本機迴路，非 1 vCPU 目標主機、非外部機器，也沒有弱網路與長時間（只有 60 秒）測試；這些留給 T9。CPU 數字重跑差異大，僅供量級參考。

---

## T8 二進位編碼與量化（P1）

依 T7 結果決定是否需要。預期方向：`moves` 改為二進位幀（房內玩家以 u16 索引取代字串 ID、座標以 i16 公分、heading 以 u8），目標每筆 7 bytes 以內。需同步修改前端 `protocol.ts` 的 `decode()`，由 Claude 負責前端部分。

### 協定版本 2：moves／sync 二進位幀（2026-11-15）

只有伺服器送出的 `moves` 與 `sync` 改為 WebSocket 二進位幀；`welcome`、`join`、`leave`、`action`、`ack`、`zone`、`pong`、`error` 與所有上行訊息維持 JSON 文字。解碼後的形狀與 v1 相同（`{ t: 'moves' | 'sync', m: MoveTuple[] }`），前端的插值、`sync` 直接套用與短編號對照不變。實作：伺服器 `server/src/protocol.rs`（`encode_batch`／`decode_batch`，連線層由 `ServerMessage::to_frame()` 選文字或二進位）；前端 `web/src/game/net/moveFrame.ts`（mock 伺服器直接載入同一個檔案）。

幀 = 1 byte 幀型 + N 筆 × 6 bytes，N = (長度 − 1) ÷ 6，0 ≤ N ≤ 200（`MAX_MOVES_PER_MESSAGE`，最大幀 1,201 bytes）。多位元組整數為 little-endian。

| 位移 | 長度 | 型別 | 內容 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 幀型：`0x01` = `moves`、`0x02` = `sync`；其他值拒絕 |
| 每筆 +0 | 1 | u8 | bit 7：moving（1 = 移動中）；bit 0～6：房內短編號 n（0～127） |
| 每筆 +1 | 2 | i16 | x，公分：`round(x × 100)`，.5 遠離零；限 ±10,000（±100 公尺，`MAX_COORD_CM`） |
| 每筆 +3 | 2 | i16 | z，公分，同上 |
| 每筆 +5 | 1 | u8 | heading：`q = round(heading × 128 ÷ π) mod 256`；解碼 `(q ≤ 128 ? q : q − 256) × π ÷ 128`，範圍 (−π, π] |

範圍與精度：

- **座標**：兩個場景的邊界是庭院 x −19～19、z −19～18，殿內 x −7.4～7.4、z −5.2～8.6（`server/src/world.rs`），伺服器先夾進場景邊界再編碼，量化後最大 ±1,900 公分，i16 可放 ±32,767。解碼端把 ±100 公尺外的值視為壞資料（留 5 倍餘裕給之後的場景），編碼端也夾在這個範圍內。精度 0.01 公尺，與上行與 v1 的 `round2` 相同；伺服器 tuple 本來就先取到 0.01，所以座標是無損的。
- **heading**：一格 2π/256 ≈ 0.0245 弧度（1.41°），最大誤差 0.7°。v1 是 0.01 弧度；角色朝向差 0.7° 在畫面上看不出來，本人校正（`correctLocal`）只用座標、不用 heading。
- **短編號**：由 u16 縮成 7 位元。伺服器配發最小的未使用編號且房間上限 50（`MAX_ROOM_CAPACITY`，有編譯期檢查 ≤ 128），實際只會用到 0～49。mock 伺服器只有一個房間，機器人上限因此是 127。
- **筆數**：從長度推算，不另存；長度不是 1 + 6N、超過 200 筆、座標超出範圍都整則拒絕（與 JSON「任一筆錯就整則丟棄」相同）。

解碼的拒絕條件在前端（`moveFrame.ts` 的 `decodeBatch`）與 Rust（`decode_batch`，負載工具與測試使用）一致，並由共用固定資料 `server/tests/protocol-v2.json`（v3 起為 `protocol-v3.json`）的 `binary.invalid` 驗證。`binary.valid` 的每筆有 `input`（伺服器編碼前的 tuple）、`hex`（幀）與 `decoded`（解碼結果）：Rust 測試（`tests/protocol.rs`）檢查 `encode(input) == hex`、`decode(hex) ≈ decoded`；前端測試（`protocol-fixtures.test.ts`）檢查 `decode(hex)` 與 `decoded` 完全相同、mock 用的編碼器輸出等於 `hex`。測試向量由獨立的第三份實作 `server/tests/protocol-v2-vectors.py`（Python，輸出 `binary` 這一段）產生，不是由任一邊的程式輸出回填；要增修向量時改這個腳本再貼回固定資料。

**版本策略：升版到 2，不做握手協商。** 理由：

- 前端與伺服器一起部署，舊前端只會出現在部署當下仍開著的分頁；`unsupported_version` → 不再重連 → 提示「遊戲已更新，請重新整理頁面」的流程已經存在並有測試，重新整理就拿到新前端。
- 協商（hello 帶支援的編碼）要讓伺服器與 mock 永久維護 JSON 與二進位兩套 `moves` 路徑，測試加倍，換到的只是「部署時開著的分頁可以不重新整理」。
- 兩個方向都不會靜默壞掉：舊前端（v1）連新伺服器，在 `hello` 就收到 `unsupported_version` 並以 1008 關閉（`tests/websocket.rs` 的 `unsupported_version_then_close` 驗證 v1 與 v3），不會收到它解不開的二進位幀；新前端（v2）連舊伺服器，同樣收到 `unsupported_version`、停止重連並提示。後者的提示文字說「遊戲已更新」不完全貼切（其實是伺服器較舊），但只在部署順序錯誤時發生，且不是靜默故障。mock 伺服器也檢查 `hello.v`。
- 上行仍是文字：伺服器收到二進位訊息照舊以 1003 關閉。

### T8 完成紀錄（2026-11-15）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（62 個測試）通過；前端 `npm run typecheck`、`npm test`（103 個測試）、`npm run build` 通過。報告：[LOAD_TEST_2026-11-15_T8.md](LOAD_TEST_2026-11-15_T8.md)（6 個情境各 60 秒，改動前以 T8 前的 commit 在同一台機器重跑，附原始 JSON 輸出）。

- 結果：`moves` 降為約 1/4（50% 情境每連線 5,438 → 1,354 bytes/s），每連線總接收量 10% 情境 1,521～1,542 → 558～567 bytes/s（−63%）、50% 情境 5,760～5,812 → 1,625～1,651 bytes/s（−72%）。**仍未達 150～460 bytes/s 預算**：10% 情境超出上限約 100 bytes/s（主因是仍為 JSON 的 `action` 廣播，約 275 bytes/s），50% 情境的 `moves` 本身就是上限的 2.9 倍。另估算線路上每則訊息還有約 64～76 bytes 的 WebSocket／TLS／TCP／IP 固定成本，每秒約 13 則就已超過 460（未量測）。後續建議見報告「其他手段」，優先順序：`action` 改用短編號或併入 tick 幀 → 降低更新頻率或只送附近玩家（會改變體感，需實機評估）。
- 上行 `move`／`stop` 不改二進位：每位移動中的玩家約 515 bytes/s，是伺服器入站流量，不計入出站預算（數字與理由見報告）。
- 負載工具：逐則解碼二進位幀（`invalid_frames`）、依訊息種類統計（`recv_by_kind`）、另算含 WebSocket 框架的 bytes（`recv_ws_bytes_per_conn_s`）；hello 帶 `PROTOCOL_VERSION`。`/metrics` 的 `temple_bytes_out_total` 改為酬載 bytes（JSON 或二進位）。
- 多人驗證：正式後端（release，本機）＋ dev server，兩個各自獨立行程的無頭 Chrome（CDP，經 `window.__game` 驅動玩家 A、讀取玩家 B 看到的 A），16 項全部通過：連線與短編號對照；A 走動中 B 看到移動中；A 停下後 B 在 1 秒內看到停止（實測 1～87 ms），`moving: 0` 只收到一次；停下後 B 的 A 位置與 A 本機相差 0（座標無損），面向差 0.004～0.010 弧度；A 進殿後 B 收到 `zone`；A 在殿內走到 (3, 3) 後 B 進殿，B 收到含 A 的 `sync` 且位置等於 A 本機、直接套用（顯示位置 = 目標位置）；A 看到 B 進殿；A 在本機瞬移 10.36 公尺後走一步，伺服器拒絕並送只含 A 的 `sync`，A 回到伺服器上的位置，B 從沒看到 A 在瞬移後的位置；兩頁沒有例外。同一腳本對 mock 伺服器（不驗證位置，所以略過校正項）13 項全部通過。另以腳本確認 mock 對 `hello.v: 1` 回 `unsupported_version` 並以 1008 關閉。

未做到：

- 沒有在真實手機或弱網路下驗證，也沒有量測線路上（TLS／TCP）的實際 bytes；這些留給 T9。
- CPU 比較不可靠：今天兩組數字都明顯高於 T7、方向不一致，判斷不出二進位編碼對 CPU 的影響（見報告）。沒有做 profile。
- 新前端連舊伺服器時的提示文字是「遊戲已更新，請重新整理頁面」，嚴格說是伺服器較舊；提示文字在 `GameCore.ts`，不在本任務範圍，沒有改。
- 無頭 Chrome 沒有使用者手勢，`enter()` 的音訊解鎖不會完成，驗證腳本直接呼叫連線部分；畫面上的角色朝向與走路動畫沒有以截圖人工確認，只比對了資料。
- mock 伺服器直接載入 `src/game/net/moveFrame.ts`（v3 起改名為 `binaryFrame.ts`），需要 Node 22.18 以上（內建型別移除）；本機為 22.23。

### 協定版本 3：action 二進位幀（2026-11-16）

T8 報告指出 10% 移動情境剩下的超出量主要來自仍為 JSON 的 `action` 廣播（每則約 103 bytes：34 bytes 的字串 `playerId`、動作 id 字串、13 位數的毫秒時間戳）。v3 只把**伺服器下行的 `action`** 改為固定 7 bytes 的二進位幀；上行的 `action`（帶 `reqId`）與 `ack` 維持 JSON（理由見下）。解碼後交給上層的形狀與 v2 完全相同（`{ t: 'action', playerId, id, startedAt }`，`startedAt` 為伺服器的 Unix 毫秒），GameCore、玩法模組與 `actionPerformed` 事件都沒有改。實作：伺服器 `server/src/protocol.rs`（`encode_action`／`decode_action`／`unwrap_started_at`，`ServerMessage::Action { n, id, started_at }` 由 `to_frame()` 編成二進位）；前端 `web/src/game/net/binaryFrame.ts`（`encodeAction`／`decodeAction`／`unwrapStartedAt`，原 `moveFrame.ts` 改名，mock 伺服器直接載入）與 `protocol.ts` 的 `FrameContext`。

| 位移 | 長度 | 型別 | 內容 |
| --- | --- | --- | --- |
| 0 | 1 | u8 | 幀型 `0x03`（`0x01`／`0x02` 仍是 `moves`／`sync`，格式不變；其他值拒絕） |
| 1 | 1 | u8 | 執行者的房內短編號 n（0～127；bit 7 保留，非 0 即拒絕） |
| 2 | 1 | u8 | 動作編號：`world::ACTIONS` 的索引（0 `bow`、1 `prostrate`、2 `chant`、3 `chant_end`、4 `incense`、5 `bell`） |
| 3 | 4 | u32 LE | `startedAt mod 2^32`（`startedAt` 為非負整數毫秒；伺服器的值本來就是 `as_millis()`） |

長度必須剛好 7 bytes，否則整則拒絕。

- **短編號 → playerId**：`NetworkClient` 持有一個 `FrameContext`，對每則解出的訊息呼叫 `observe()`：`welcome` 重建 `n → id`（含自己）、`join` 加入（同一玩家換編號時先移除舊的）、`leave` 移除。伺服器保證同一條連線上 `join` 一定比該玩家的 `action` 早到，`leave` 之後不再有他的 `action`。**對照不到的 n**（理論上只會是協定錯誤）與**未知的動作編號**都讓 `decode()` 回傳 `null`、整則忽略，不會以錯誤的玩家或動作播放；兩者都有測試（`NetworkClient.test.ts`、`protocol-fixtures.test.ts`、固定資料 `binary.action.invalid`）。
- **startedAt 的回繞**：只送低 32 位元（每 2^32 ms ≈ 49.7 天回繞一次）。客戶端以「估計的伺服器現在時間」為參考值 R（`performance.now()` + 最近一次 `welcome`／`pong` 的 `serverTime − performance.now()`），取 mod 2^32 相同且離 R 最近的值：`startedAt = floor(R) + d`，`d = (low − floor(R)) mod 2^32` 換到 [−2^31, 2^31)。只要真正的 `startedAt − R` 在 [−2^31, 2^31) ms（約 ±24.8 天）內就還原無誤，跨過回繞點也一樣（有測試向量）。實際差距只有轉送延遲加上時鐘估計誤差（毫秒到秒）；手機分頁凍結數小時後才一次收到也仍正確，所以敲鐘的撞擊時刻（`startedAt + BELL_HIT_MS`）、誦經的節拍格、晚到的「起身」都與 v2 語意相同。範圍外（差距超過 24.8 天）會解成相差 2^32 ms 的值，實務上不會發生（連線不可能維持那麼久不收 `welcome`）。為什麼不用更短的相對時間：u16 只有 ±32.8 秒，分頁凍結超過半分鐘就會把舊動作解成未來的時間（鎖住角色）；u24 有 ±2.3 小時、省 1 byte，風險與省下的量（約 2.6 bytes/s）都很小，選擇了沒有實務風險的 u32。
- **動作編號對照表**是協定的一部分，只存在兩份：伺服器 `world::ACTIONS`（同時是允許清單，負載工具直接引用，不再有自己的副本）與前端 `ACTION_CODES`（mock 伺服器直接當允許清單，不再有自己的副本）。兩邊的測試都比對固定資料的 `binary.action.codes`，任一邊改了順序或內容測試就失敗。新動作只能加在尾端（舊客戶端收到不認得的編號會整則忽略，與 v2 時不認得動作 id 的效果相同）；改順序或刪除要升協定版本。
- **固定資料**改名為 `server/tests/protocol-v3.json`（依 v1 → v2 的慣例），JSON 範例移除了 `action`（v3 只以二進位送出，JSON 的 `action` 視為無效）；`binary.action` 有 `codes`、`valid`（`input` → `hex` → `decoded`，每個動作一筆，含 n = 127、低 32 位元 = 0 與 2^32 − 1）、`invalid`（長度不符、n ≥ 128、未知動作編號）與 `unwrap`（一般延遲、時鐘估計偏快、小數參考值、跨回繞兩個方向、凍結 10 分鐘、延遲 20 天、範圍邊界與範圍外）。向量由獨立的 `server/tests/protocol-v3-vectors.py`（原 v2 腳本加上 action 的實作）產生，不是由任一邊的輸出回填。原本 v2 向量中的「未知幀型 0x03」改為 0x04（0x03 現在是 action）。
- **上行 `action` 與 `ack` 不改**：上行是入站流量，不計入出站預算（同 T8 對 `move`／`stop` 的理由）；`ack` 只回給執行者本人，負載測試中每連線約 2 bytes/s（0.05 則/s），改二進位省不到 2 bytes/s，卻要讓 `reqId` 的去重快取與重送路徑多一套格式。
- **版本**：升為 3，策略同 v2（不做握手協商）。v1／v2 的前端連到 v3 伺服器在 `hello` 就收到 `unsupported_version` 並以 1008 關閉（`tests/websocket.rs` 驗證 v1、v2、v4），不會收到它解不開的 action 幀；mock 伺服器同樣檢查 `hello.v`。

### 協定版本 3 完成紀錄（2026-11-16）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（66 個測試）通過；前端 `npm run typecheck`、`npm test`（143 個測試）、`npm run build` 通過。報告：[LOAD_TEST_2026-11-16_ACTION.md](LOAD_TEST_2026-11-16_ACTION.md)（50／500 連線 × 10%／50% 各 60 秒，改動前以 `b2359ca` 今天在同一台機器重跑，附原始 JSON 輸出）。

- 結果：每則 `action` 由約 104 bytes 降為 7 bytes；每連線總接收量 10% 情境 547～563 → **303～304 bytes/s**（−45%）、50% 情境 1,634～1,647 → **1,384～1,385 bytes/s**（−16%）。**10% 情境的酬載進入 150～460 預算；50% 情境沒有**，剩下的是 `moves` 本身（1,354 bytes/s）。每秒訊息數沒有變（約 13 則），T8 估算的線路固定成本（約 830～990 bytes/s，未量測）也沒有變，以 IP 層計費時兩個情境都還超出預算。下一步見報告：把 `action` 併進 tick 幀以減少則數、降低 tick 或興趣範圍（會改變體感）、T9 實測線路 bytes。
- 多人驗證（無頭 Chrome + CDP，兩個獨立的 Chrome 程序當玩家 A、B，經 `window.__game` 驅動 A、讀 B 收到的訊息與畫面狀態）：mock 伺服器（0 機器人）16 項全部通過；正式後端（release，本機）17 項，第一輪 15／17（A 剛載入時送出的合十晚約 400 ms 才到伺服器，`startedAt` 是伺服器收到的時刻，所以與 A 本機開始時刻差 400 ms，片段也已在檢查前播完；B 還原出的值仍與伺服器的值一致），重跑一輪 17／17。檢查內容：B 名單中 A 的短編號；合十、敲鐘、誦經、起身四個動作 B 都收到、`playerId` 與 `id` 正確；B 還原的 `startedAt`（整數 Unix 毫秒）與 A 本機開始時刻（換成牆鐘）相差 0.3～11 ms；B 的 `actionPerformed.startedAt + serverOffset` 與訊息的 `startedAt` 完全相等（GameCore 的換算語意不變）；B 上 A 的動作片段是 `bow`／`chant`；B 的撞木時間軸起點等於事件的 `startedAt`（撞擊時刻 = `startedAt + BELL_HIT_MS`）；誦經 3 秒後 B 上的 A 仍鎖定約 20～21 秒；A 提前起身後 B 收到 `chant_end` 並解除鎖定。進殿在正式後端是實際走進殿門出入口。

未做到：

- 沒有以截圖或耳朵確認畫面與聲音（無頭 Chrome 沒有使用者手勢，音訊沒有解鎖）；撞擊時刻與誦經節拍只比對了資料（撞木與玩法收到的 `startedAt`），沒有量測實際出聲的時刻。
- 沒有真實手機、弱網路與跨機器時鐘的驗證；回繞處理只以測試向量驗證（實際要 49.7 天才會遇到一次回繞）。
- CPU 比較仍不可靠（每情境一輪、方向不一致），沒有做 profile。

### 協定增修：文字聊天 `chat`（2026-11-16，向下相容，不升版號）

- **上行** `{ "t": "chat", "text": string }`：原始字串上限 `MAX_CHAT_RAW_BYTES`（512 UTF-8 bytes），超過或缺欄位／型別不符都是無效訊息（走無效訊息計數）。
- **清理**（`protocol::clean_chat`）：移除控制字元（C0、C1）與 U+200B～U+200F、U+202A～U+202E、U+2066～U+2069、U+FEFF；連續空白（含換行、tab）壓成單一空格；trim；最多 `CHAT_MAX_CHARS`（80）個 Unicode 字元（char，不是 byte）。清理後為空就丟棄，不回錯誤。
- **限速**：`rate_limit.rs` 的 chat bucket 突發 3、每秒補充 0.5；同時算入全部訊息的總 bucket。超出者丟棄，沿用「超出計數／連續超出關閉連線」。
- **下行** `{ "t": "chat", "id", "text", "at" }`（JSON；`at` 為伺服器 Unix 毫秒）：由房間 actor 廣播給同房所有在線玩家，不分場景，含發話者本人；斷線保留中的玩家不送。連線層到房間的指令以 `try_send` 送出（佇列滿時丟棄）。
- 固定資料 `protocol-v4.json` 的 `client`／`server` 各加一筆；缺 `text`、`text` 非字串的案例在 `tests/protocol.rs`。

### 協定增修：玩家衣裝 `outfit`（2026-11-16，向下相容，不升版號）

衣裝是整數編號 `0..OUTFIT_COUNT-1`（`OUTFIT_COUNT = 8`，`protocol::OUTFIT_COUNT`；前端 `protocol.ts` 同名，固定資料 `protocol-v4.json` 的 `outfitCount` 鎖住兩邊）。外觀由客戶端決定，伺服器只驗證範圍、保存、轉送。

**新增衣裝**（2026-11-16 由 6 套增為 8 套：行腳僧、武僧短褂）：只能加在尾端，不可改順序或刪除；同一個變更內改 `protocol::OUTFIT_COUNT`、前端 `OUTFIT_COUNT`、`web/scripts/mock-server.mjs` 與固定資料的 `outfitCount`（測試鎖住四處一致），負載工具與 mock 的機器人隨機衣裝直接用 `OUTFIT_COUNT`。伺服器對上行的範圍驗證維持嚴格；前端的下行驗證刻意寬鬆（0～255 的整數都接受），還沒重新整理的舊分頁收到不認得的編號時顯示為預設衣裝，不會因此丟掉 `welcome`／`join`。

- **`hello`** 新增可選欄位 `outfit`：缺少或無效（非整數、超出範圍、型別不符）一律當作 0，不拒絕連線（`protocol::parse_outfit`）。
- **`PlayerSnapshot`** 新增 `outfit`（伺服器一律送出），`welcome.players` 與 `join` 因此帶衣裝。前端把缺少視為合法（舊伺服器相容）；0～255 的整數都接受，不認得的編號顯示為預設衣裝；不是整數或為負則整則忽略。
- **上行** `{ "t": "outfit", "outfit": n }`（不需 reqId／ack）：無效值丟棄（不計入無效訊息）；`rate_limit.rs` 的 outfit bucket 與 chat 同規則（突發 3、每秒補 0.5，計數各自獨立，同時算入總 bucket）；與目前相同不廣播；否則保存並廣播下行 `{ "t": "outfit", "id", "outfit" }`（JSON）給同房所有在線玩家，不分場景、含本人。連線層到房間的指令以 `send().await` 送出（是狀態，不可丟棄）。
- **恢復連線**：衣裝留在玩家狀態裡，斷線保留期間與 `resumeToken` 恢復都保留。恢復時 `hello` 帶了有效且不同的 `outfit` 以它為準（`welcome` 已含新值），並在 `welcome` 送出後對其他人廣播一則 `outfit`；相同或沒帶則不廣播。
- **客戶端**：`NetworkClient.setOutfit(n)` 記住衣裝（每次 `hello` 都帶，含重連），已連線時送出；客戶端限速（補充間隔多留 10%）擋下時只保留最新的一個值、額度恢復後補送，不排隊；斷線時不送。
- 固定資料 `protocol-v4.json` 加入 `outfitCount`、帶衣裝的 `hello`／`welcome`／`join`、上行與下行 `outfit`（手寫，`protocol-v4-vectors.py` 只產生 `binary` 一段，不會覆蓋）；測試在 `tests/protocol.rs`、`tests/gameplay.rs`、`src/room/tests.rs`、`src/rate_limit.rs` 與前端 `net/outfit.test.ts`。負載工具的機器人 `hello` 帶隨機衣裝。

### 協定版本 4：登入與改名（2026-11-16）

v4 建立在 v3 加上 `chat` 與 `outfit` 兩項增修（見上兩節）之上：這兩項的訊息與規則不變，`hello` 同時可帶 `outfit` 與 `session`，`welcome`／`join` 的快照照舊帶衣裝；斷線恢復時先套用名字再套用衣裝，`welcome` 送出後依序廣播 `name` 與 `outfit`。

玩家可以用 Google 或 LINE 登入，或以訪客身份進入；進場後可以改名。**不引入資料庫**（T10 才有 PostgreSQL）：登入狀態是伺服器以 HMAC 簽章的無狀態 session 權杖，伺服器不存任何登入資料。玩家的身分目前只用來回 `welcome.auth`，沒有任何持久化或以身分為鍵的功能。實作：`server/src/auth.rs`（端點、流程、權杖）、`config.rs`（設定）、`protocol.rs`、`connection.rs`、`room.rs`（改名）、`rate_limit.rs`（改名頻率）。

**訊息**（二進位幀與 v3 完全相同；固定資料改名為 `server/tests/protocol-v4.json`，產生二進位向量的腳本改名為 `protocol-v4-vectors.py`，輸出不變）：

| 方向 | 訊息 | 說明 |
| --- | --- | --- |
| 上行 | `{ t:'hello', v:4, name, resumeToken?, session? }` | `session` 選填，上限 512 UTF-8 bytes（超過＝無效訊息，與其他字串上限一致；空字串不算無效，只是驗證不過）。驗證通過＝已登入；缺少、過期、簽章不符或伺服器沒設定 `SESSION_SECRET` 都當訪客，**不拒絕連線**。 |
| 下行 | `welcome` 新增必填 `auth: 'guest' \| 'google' \| 'line'` | 這條連線這次 `hello` 的驗證結果；前端據此得知權杖是否仍有效。 |
| 上行 | `{ t:'rename', name }` | 原始字串上限 256 bytes（同 `hello.name`），清理規則與 `hello` 共用 `clean_name()`。`hello` 之前送＝無效訊息。頻率限制以**玩家**為單位（房間的玩家狀態，`rename` 與帶新名字的斷線恢復共用）：突發 2 次、之後平均每 2 秒 1 次；超過的忽略並計入 `/metrics` 的速率限制計數，不關閉連線。rename 另受每連線全部訊息每秒 30 則的總額度限制。 |
| 下行 | `{ t:'name', id, name }` | 改名成功後送給同房所有人（含本人、不分場景），`name` 是清理後的結果；清理後與目前名字相同時不送。之後的 `welcome`／`join` 快照帶新名字。 |

- **斷線恢復**：`hello.name` 清理後與保留的名字不同時採用新名字，送出 `welcome`（已是新名字）後對全房廣播 `name`（前端改名後斷線重連，名字不會退回舊的）。這次改名同樣扣該玩家的改名額度；額度用完時保留舊名、不廣播，`welcome` 的快照是舊名，前端以它為準。`session` 每次 `hello` 都重新驗證，`welcome.auth` 反映這次的結果（例如權杖在保留期間過期 → `guest`）。
- **版本**：升為 4，策略同 v2／v3（不協商）：`hello.v != 4` 回 `unsupported_version`（訊息 `Protocol version 4 required`）後以 1008 關閉。`tests/websocket.rs` 的 `unsupported_version_then_close` 驗證 v1、v2、v3、v5。負載工具以 `PROTOCOL_VERSION` 送 `hello`（訪客）。

**HTTP 端點**（與 `/ws` 同一個 Axum 服務；反向代理要把 `/auth` 也轉給 server，見 [DEPLOY.md](DEPLOY.md)「登入（Google／LINE）」）：

| 端點 | 回應 |
| --- | --- |
| `GET /auth/providers` | `200 {"providers":[...]}`，只列出設定完整的提供者（沒有就是 `[]`）。`Origin` 在 `ALLOWED_ORIGINS` 內時回 `Access-Control-Allow-Origin: <該 origin>`；一律 `Vary: Origin`、`Cache-Control: no-store`。 |
| `GET /auth/{provider}/start?origin=<origin>` | 302 到提供者的授權頁並設定流程 cookie。`origin` 以 `normalize_origin()` 正規化後必須**完全等於** `ALLOWED_ORIGINS` 之一，否則 400（不會成為 open redirect）。未設定／未知的提供者 404。 |
| `GET /auth/{provider}/callback?code&state` | 成功：302 到 `<origin>/#session=<權杖>&provider=<google\|line>`。失敗：302 到 `<origin>/#auth_error=cancelled`（`error=access_denied`，大小寫不拘：LINE 文件寫 `ACCESS_DENIED`）或 `#auth_error=failed`（其他所有原因）；提供者的錯誤訊息、授權碼等都不放進網址。`state` 還原不出仍在允許清單內的 origin 時回 400 純文字。 |

`start` 與 `callback` 的回應都帶 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。session 走 fragment 而不是 cookie：前端與 server 不一定同源，WebSocket 也不必依賴 cookie；fragment 不會送到任何伺服器、也不會出現在 Referer。

**安全設計**：

- **授權碼流程＋PKCE（S256）＋`state`＋`nonce`**，scope 只有 `openid`（只用 `sub`；不要求也不儲存姓名、頭像、email）。`start` 產生 32 bytes 隨機的 PKCE verifier（base64url 43 字元）、nonce 與隨機值 `r`：
  - **流程 cookie** `temple_auth`（`HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600`，`AUTH_PUBLIC_URL` 是 https 時加 `Secure`）：簽章過的 `{提供者, r, verifier, nonce, 到期}`。verifier 只在這裡，**不出現在任何網址**（放進 `state` 會跟授權碼一起經過瀏覽器網址列，PKCE 就沒有意義）。
  - **`state`**：簽章過的 `{origin, r, 到期}`。失敗時仍能導回前端，所以 origin 放在 state；callback 再確認它仍在 `ALLOWED_ORIGINS` 內。
  - callback 要求 cookie 與 state 的簽章、10 分鐘期限都有效、cookie 的提供者與路徑相符、兩邊的 `r` 相同：callback 必須回到發起登入的同一個瀏覽器，攻擊者無法把自己的授權碼塞給受害者（login CSRF）。callback 的回應清掉 cookie（`Max-Age=0`）。伺服器不存流程狀態；簽章以不同的前綴區分用途（session／cookie／state），一種值不能冒充另一種。
- **ID token**：以授權碼＋verifier 向 token endpoint 換（`application/x-www-form-urlencoded`，body 帶 `client_id`／`client_secret`；Google 與 LINE 的官方文件都接受），檢查 `iss`（Google：`https://accounts.google.com` 或 `accounts.google.com`；LINE：`https://access.line.me`）、`aud`（＝我方 client id／channel ID；多個 audience 時另要求 `azp`）、`exp`、`nonce`，`sub` 須為 1～255 bytes。**不驗證 JWT 簽章**，依據（程式註解 `validate_id_token` 有原文出處）：OpenID Connect Core 1.0 §3.1.3.7 第 6 點（ID token 由 client 直接從 token endpoint 取得時，可以用 TLS 伺服器驗證取代簽章檢查）；Google 文件（從 token endpoint 經無中介的 HTTPS 取得時可確信 token 來自 Google）；LINE 文件（「除非 ID token 是直接從 LINE Platform 取得，否則要在伺服器驗證」）。所以正式端點固定是 https（`ProviderEndpoints::google()`／`line()`），只有整合測試注入本機 http 的假提供者。
- **session 權杖**：`base64url(payload).base64url(HMAC-SHA256)`，payload 只有提供者、到期（30 天，Unix 秒）與 `sub`（`<g|l>:<exp>:<sub>`）；以 `hmac` crate 的 `verify_slice` 常數時間比對。`sub` 上限 255 bytes 時權杖最長約 400 bytes（測試 `session_tokens_fit_the_hello_limit`），一般長度約 100 bytes。`sub` 只是 base64，未加密（權杖只交給本人）。
- **日誌**：只記 `login succeeded`／`login failed` 與固定的原因字串；不印 session 權杖、授權碼、client secret、`SESSION_SECRET` 或 `sub`（啟動日誌只列啟用的提供者名稱）。
- **對外請求**：`reqwest`（rustls），連線與整體逾時 5 秒、不跟隨轉址、回應上限 64 KiB（逐塊讀取，超過即失敗）；`code`／`state` 超過 2,048 bytes 視為失敗。同時進行中的 token endpoint 請求整台伺服器最多 8 個（`MAX_CONCURRENT_EXCHANGES`，`tokio::sync::Semaphore`），拿不到名額時最多等 2 秒（`EXCHANGE_WAIT`），之後 `auth_error=failed`。每個登入流程（cookie 與 state 共用的隨機值 `r`）只能換一次權杖：重放的在佔名額之前就失敗（記憶體內的已用清單，到期移除、上限 `USED_FLOWS_CAP` 筆，滿了淘汰最舊的）。`/start` 不花對外請求、隨時可拿新流程，所以每個來源的次數另外限制：設定 `CLIENT_IP_HEADER`（代理寫入用戶端位址的標頭）時，伺服器對 `/auth/{provider}/start`／`callback` 做每個來源的權杖桶（突發 20、每 3 秒補 1、IPv6 以 /64 計、超過回 429、標頭缺少或無效的共用一個桶），否則交給反向代理；各種部署該填哪個標頭與前提見 docs/DEPLOY.md「每個來源的頻率限制」。測試：`ip_limiter_buckets_per_source_ipv6_per_64_and_missing_headers_share_one`、`auth_requests_are_rate_limited_per_client_ip_when_the_header_is_configured`。
- **HTTP 日誌**：`TraceLayer` 的 span 只記 method 與 path（自訂 `make_span_with`），不記查詢字串；tower-http 預設的 span 在 DEBUG 等級記完整 URI，會把 callback 的 `code`／`state` 寫進日誌。callback 的每個失敗分支都是一般的錯誤回應，沒有 `unwrap`（`reqwest` 只在 HTTP handler 內使用，不進房間 actor）。
- **設定**（`config.rs`，全部選填，空字串＝未設定）：`SESSION_SECRET`（至少 32 bytes，太短啟動失敗）、`AUTH_PUBLIC_URL`（以 `normalize_origin()` 正規化；redirect URI = `<AUTH_PUBLIC_URL>/auth/<provider>/callback`）、`GOOGLE_CLIENT_ID`／`GOOGLE_CLIENT_SECRET`、`LINE_CHANNEL_ID`／`LINE_CHANNEL_SECRET`。提供者的 id／secret 只設一個，或設了提供者卻缺 `SESSION_SECRET`／`AUTH_PUBLIC_URL`，都啟動失敗並列出缺的變數。全都沒設時與 v3 相同（純訪客，`/auth/*` 回 404，`/auth/providers` 回 `[]`）。只設 `SESSION_SECRET` 也可以（能驗證權杖，但沒有提供者能簽發）。

**已知限制**：

- **沒有撤銷機制**：權杖在 30 天內一直有效；要讓所有權杖失效只能輪替 `SESSION_SECRET`（所有人登出）。沒有「登出其他裝置」。程式註解（`SESSION_TTL_SECS`）與 DEPLOY.md 都寫明。
- 同一個瀏覽器同時開兩個登入流程時，後開的會覆蓋流程 cookie，先開的那個 callback 會得到 `auth_error=failed`。
- 身分只決定 `welcome.auth`：同一個帳號可以同時在多個分頁／裝置進場，名字也不跟帳號綁定（沒有資料庫）。
- 重新整理頁面後前端不帶 `resumeToken`，舊角色在保留期內會與新角色並存約 30 秒（`RESUME_GRACE_SECONDS`；既有行為，非本次引入）。
- 已啟用登入後不可移除或更換 `SESSION_SECRET`：所有玩家的權杖失效（前端收到 `guest` 會清掉本機權杖），需要重新登入。

### 協定版本 4 完成紀錄（2026-11-16，後端）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（105 個測試：lib 55、gameplay 14、loadtest 1、login 10、logging 1、metrics 3、protocol 9、websocket 12；併入 main 的 chat 與 outfit 之後的數字）在本機（Windows，Rust 1.95.0）通過。

稽核後修正（同日，獨立安全審查退回的三項）：

1. **改名頻率可被斷線恢復繞過**：原本的限制在連線上，而 `hello` 帶 `resumeToken` 與不同名字會改名並廣播、每次 `welcome` 又給新的 token，腳本可每秒數十次洗全房的名牌。改為每位玩家一份額度（`room.rs` 的 `Player::take_rename`，`Room::rename` 與 `Room::resume` 共用），刪除原本每連線的 rename bucket（`rate_limit.rs` 回到改動前）。測試：`repeated_resumes_with_new_names_cannot_bypass_the_rename_limit`（WebSocket，連續 6 次恢復改名只有 2 次生效與廣播，之後 `rename` 也被擋）、`resume_renames_share_the_per_player_rename_budget`（房間層，含額度回復）。
2. **token endpoint 請求沒有併發上限**：合法的 cookie＋state 在 10 分鐘內可帶亂數 code 重複打 callback，每次都以我方憑證向提供者發請求。加上 `MAX_CONCURRENT_EXCHANGES`（8）的 semaphore。測試：`token_exchanges_are_capped_and_queued_briefly`、`a_login_flow_exchanges_only_once_and_replays_fail_without_the_provider`。
   - 2026-11-23 補強（issue #31）：8 個名額可以被同一組流程的重放佔滿，合法使用者回來時立即失敗。改為每個流程只能換一次（重放的 20 個 callback 只有 1 個到達提供者，其餘在 600 ms 內失敗、不佔名額），拿不到名額時最多等 2 秒（20 個獨立流程同時回來、提供者延遲 500 ms：同時進行的 ≤ 8、全部成功；名額被超過等待時間的慢請求佔滿時，多出的那一個約 2 秒後失敗）。
3. **DEBUG 日誌記下授權碼與 state**：`TraceLayer` 改為自訂 span（method＋path）。測試：`tests/logging.rs` `debug_logs_never_contain_the_query_string_or_secrets`（獨立行程、全域 DEBUG subscriber，打 start 與成功／失敗的 callback 後，日誌不含 code、state、nonce、流程 cookie、client secret、`SESSION_SECRET`、`code=`、`state=`，且含 `path=/auth/google/callback` 與 `login failed`）。已確認把 `TraceLayer` 改回預設時這個測試失敗（`secret-code-123 leaked into logs`）。

| 驗收項目 | 測試 |
| --- | --- |
| 完整登入流程（Google、LINE 各一條）：`start` → 假提供者 → `callback` → session → WebSocket `hello` → `welcome.auth` | `tests/login.rs` `google_and_line_login_end_to_end_then_websocket_reports_the_provider`（同時檢查授權網址參數、scope 只有 `openid`、S256、redirect_uri、token endpoint 收到的 client 認證與 PKCE verifier、`/auth/providers` 與 CORS） |
| 失敗路徑：nonce、`aud`、`iss` 不符、ID token 過期、token endpoint 錯誤、state 與 cookie 不符（login CSRF）、沒有 cookie、使用者取消（`access_denied`／`ACCESS_DENIED`）、其他錯誤、不認得的 code | `failed_logins_redirect_with_a_fixed_error_code` |
| origin 不在允許清單（400、不導向）、正規化後相同可以、未設定／未知提供者（404）、竄改或缺少 state（400） | `bad_origins_states_and_unknown_providers_are_rejected` |
| 沒有 `SESSION_SECRET`：`/auth/*` 404、`providers` 為空且不回 CORS、任何權杖都是訪客 | `without_session_secret_auth_endpoints_are_off_and_everyone_is_a_guest` |
| session 權杖：往返、竄改任一位元、過期、不同 secret、用途分離、長度 ≤ 512 | `src/auth.rs` `session_round_trip`、`tampering_any_bit_fails`、`expired_session_fails`、`different_secret_fails`、`purposes_are_separated`、`session_tokens_fit_the_hello_limit`；ID token 欄位檢查 `id_token_claims_are_checked` |
| 無效／過期／他台伺服器的 session 仍以訪客進場；超過 512 bytes 是無效訊息；恢復連線時重新驗證 | `invalid_or_expired_sessions_still_join_as_guests_and_resume_rechecks` |
| rename：廣播給同房所有人（含殿內的人與本人）、清理規則、同名不廣播、之後加入者的 welcome | `rename_reaches_everyone_including_other_zones_and_self_and_new_joiners_see_it`；房間層 `rename_reaches_everyone_in_every_zone_once_and_later_snapshots_follow` |
| rename：`hello` 前無效、超過 256 bytes 無效、頻率限制（每位玩家突發 2、約 2 秒 1 次）且不斷線；斷線恢復不能繞過 | `rename_is_rate_limited_ignored_before_hello_and_over_limit_is_invalid`、`repeated_resumes_with_new_names_cannot_bypass_the_rename_limit`；房間層 `resume_renames_share_the_per_player_rename_budget` |
| 恢復連線帶新名字：採用並廣播（含本人），同名不廣播 | `resuming_with_a_new_name_adopts_and_broadcasts_it`；房間層 `resume_adopts_a_new_name_broadcasts_it_and_reports_the_new_auth` |
| v1／v2／v3／v5 的 `hello` 收到 `unsupported_version` 並以 1008 關閉 | `tests/websocket.rs` `unsupported_version_then_close` |
| 固定資料 `protocol-v4.json`：有效範例往返、`invalid.client` 被伺服器視為無效、`invalid.server` 無法反序列化、二進位向量不變 | `tests/protocol.rs` `shared_frontend_fixtures_round_trip`、`shared_invalid_examples_are_rejected`、`shared_binary_vectors_encode_and_decode`、`shared_action_vectors_encode_decode_and_unwrap`；`python -I server/tests/protocol-v4-vectors.py` 的輸出與固定資料的 `binary` 完全相同 |
| 設定：全部選填、secret 太短、只設一半、缺 `SESSION_SECRET`／`AUTH_PUBLIC_URL`、`AUTH_PUBLIC_URL` 有路徑 | `config.rs` `auth_is_optional_and_providers_need_every_setting`；另以 debug 執行檔實測三種錯誤設定皆以結束碼 1 啟動失敗並印出缺少的變數 |

未做到：

- **沒有真實的 Google／LINE 憑證，沒有打過真正的提供者**。端點、參數、scope 與 `iss` 依官方文件（Google OpenID Connect、LINE Login v2.1 的整合、PKCE 與 ID token 驗證頁）實作，整合測試只對本機的假提供者跑。特別是 Google 文件寫 scope「以 `openid` 開頭，再加上 `profile`、`email` 或兩者」，只送 `openid` 是否被接受**未實測**；若被拒，最小修正是改送 `openid email` 或 `openid profile`（仍然不儲存那些欄位）。
- 沒有建置 Docker 映像（本機 Docker 沒有執行）；`aws-lc-sys` 需要 C 編譯器，`rust:1.95.0-bookworm` 應該具備，CI 的 `docker build` 會驗證。
- 沒有在瀏覽器實測登入與改名（前端由另一個任務實作）。

### 協定版本 5 完成紀錄（2026-11-21，後端：庭院碰碰車）

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（2026-11-22 併入 `main` 後：168 個測試，lib 115、gameplay 14、loadtest 1、login 10、logging 1、metrics 3、protocol 12、websocket 12）在本機（Windows 11，rustc 1.95.0）通過。
負載測試報告見 [LOAD_TEST_2026-11-21_VEHICLES.md](LOAD_TEST_2026-11-21_VEHICLES.md)。

| 驗收項目 | 測試／驗證 |
| --- | --- |
| 剛體模擬與碰撞：Rapier3d 整合、邊界與庭院障礙物阻擋、車車彈性碰撞（restitution 0.6）、動態阻尼 | `src/vehicles/world.rs` 的 `car_never_enters_a_solid_or_leaves_bounds`、`hitting_a_wall_reports_a_bump`、`drive_script_matches_fixture` 等單元測試；`tests/gameplay.rs` |
| 車輛駕駛動力學：純函式轉向 Gain、車速與倒車判定、側向抓地力衰減、阻尼衰減 | `src/vehicles/drive.rs` 的 `full_stick_ahead_pushes_forward`、`steers_toward_target_on_the_short_side`、`stick_behind_at_low_speed_reverses` 等單元測試 |
| 協定版本 5：二進位 `cars` 幀（0x04，表頭 3 bytes + 12 bytes/車）、`claim`、`ride`、`drive`、`car`、`carGone`、`knock` | `tests/protocol.rs`（二進位往返、JSON 往返、shared 向量檔驗證）、`tests/websocket.rs` |
| 房間整合：檔口借車範圍驗證（2.5m 內）、冷卻時間（20s）、閒置下車（60s）、停放車輛淡出回收（15s）、下車位置偏移（1.1m） | `src/room/vehicles.rs`、`tests/websocket.rs` |
| 撞飛與無敵機制：大於 2.5 m/s 撞擊步行動作者、拋物線飛行與恢復（各 900ms）、無敵保護（3000ms）、打斷當前動作 | `tests/gameplay.rs`、`src/room/vehicles.rs` |
| 物理耗時指標：`temple_physics_step_seconds` 直方圖與 `temple_physics_step_seconds_max` 測量 | `tests/metrics.rs`、`/metrics` 端點實測 |
| 負載工具與壓測：`loadtest --drivers <N>` 司機狀態機、10 房 100 車 500 連線 60 秒量測 | `tests/loadtest.rs`、[LOAD_TEST_2026-11-21_VEHICLES.md](LOAD_TEST_2026-11-21_VEHICLES.md)（2026-11-22 重新量測：每步平均 202 µs、最大 2.25 ms；每連線接收 3,025 bytes/s，其中 `cars` 1,845） |

更新（2026-11-21，前端已完成）：
- 前端視覺、駕駛操控、檔口 UI、預測模擬與重播校正已實作（PR #40、PR #41）。
- 現行前端回歸測試 `netsim.test.ts` 以與前端相同的 Rapier WASM 模擬伺服器，每 2 個 30 Hz 物理步送出一則 `cars`，通過現行 v6 編解碼與量化。蛇行與走走停停各 4 秒，零延遲、單程 40～55 ms 與 100～140 ms 三種情境的位置校正量 p95 均低於 0.30 m。Rust 的實際 WebSocket 傳輸與手機公網連線的校正分佈待實測。完整條件見 [物理引擎](TECH_STACK.md#物理引擎)。
- 領車（2026-11-22）：`claim` 不帶車種，房間在還有餘額的車種裡依 `shared/vehicles.json` 的 `weight` 抽一種（`room/vehicles.rs` 的 `pick_kind`、`roll_kind`；測試 `pick_kind_skips_full_kinds_and_follows_weights`、`claim_without_kind_draws_a_car`）。舊客戶端多帶的 `kind` 會被忽略。

未做到／限制：
- **負載測試為本機迴路**：伺服器負載測試未經真實外網長距離延遲與公網丟包抖動測試。

### 協定版本 6：`cars` 幀帶撞擊種類（2026-11-22）

v5 的 `cars` 幀每台車只有一個 `bumped` 位元，不說撞到什麼。v6 改由伺服器說出撞到的種類，讓前端為建築、樹、車播不同的音效。舊客戶端會把新的 bit 6 當成保留位元而拒絕整則，所以升版；`hello.v` 不是 6 一律回 `unsupported_version`（訊息 `Protocol version 6 required`）。

`cars` 幀（0x04）的表頭（1 byte 幀型 + 2 bytes ack，u16 little-endian）與每台車 12 bytes 的其餘欄位都不變，只改旗標 byte：

| 位移 | 型別 | 內容 |
| --- | --- | --- |
| 0 | u8 | bit 0～3：車號 c（0..15）；bit 4：occupied；bit 5～6：`bump` = `(flag >> 5) & 0x03`；bit 7：保留，必須為 0（解碼時不為 0 就拒絕整則） |
| 1 | i16 | x，公分（四捨五入，.5 遠離零），限 ±100 公尺 |
| 3 | i16 | z，公分，同上 |
| 5 | i16 | heading，`round(heading × 32768 / π)` 轉 i16（π → −32768），解碼 `q × π / 32768` ∈ [−π, π) |
| 7 | i16 | vx，公分/秒（夾在 ±3000） |
| 9 | i16 | vz，公分/秒（夾在 ±3000） |
| 11 | i8 | w，單位 1/16 rad/s（夾在 ±127） |

`bump`（`protocol.rs` 的 `BUMP_NONE`／`BUMP_WALL`／`BUMP_TREE`／`BUMP_CAR`）：

| 值 | 意義 |
| --- | --- |
| 0 | 沒撞 |
| 1 | wall：建築與其他靜態物（主殿、鐘亭、檔口、香爐、石燈籠、四面邊界牆） |
| 2 | tree：樹 |
| 3 | car：另一台車（兩台都標 3） |

語意：

- 門檻不變：接觸力（Rapier 的 total force magnitude）≥ 車重 × 3.0 才算撞。
- 一台車在同一個廣播間隔內（兩次 `cars` 廣播之間的所有物理步）有多個超過門檻的接觸時，取接觸力最大那一個的種類；廣播後清除（`VehicleWorld::clear_bumped`，時機與 v5 相同）。
- 與步行玩家碰撞體（空車才與步行者碰撞，用來讓人推得動空車）的接觸不設 bump：撞人由既有的 `knock` 訊息表示。
- 樹的辨識：`world.rs` 另列 `COURTYARD_TREES`（抄自 `layout.ts` 的 `TREES`），`COURTYARD_SOLIDS` 由「樹以外的靜態物」與它串接而成，`Zone::trees` 指向它；車輛物理世界建立靜態碰撞體時依 `zone.trees` 在 collider 的 `user_data` 標上 wall 或 tree（步行者標 0、車以 `collider_to_car` 辨識），不靠清單順序。9 棵樹的位置與大小由 `world::tests::world_matches_shared_geometry`（固定資料 `tests/world-geometry.json`）鎖住。
- 固定資料改名為 `server/tests/protocol-v6.json`，產生腳本 `server/tests/protocol-v6-vectors.py`。車輛物件的欄位由 `bumped`（布林）改為 `bump`（整數 0..3）；`binary.cars.valid` 涵蓋 0～3 四個值（7 筆），`invalid` 中原本「保留位元 bit 6 為 1」在 v6 是合法的 bump = 2，改為「bit 7 為 1（旗標 0xff）」，與原本的「bit 7 為 1」共 7 筆。

| 驗收項目 | 測試 |
| --- | --- |
| 四種 bump 的編解碼來回、bit 7 被拒絕、bump > 3 不編碼 | `tests/protocol.rs` 的 `cars_bump_kinds_round_trip_and_bit7_is_rejected`、`cars_encoding_refuses_what_the_frame_cannot_carry`、`shared_cars_vectors_encode_and_decode` |
| 車撞牆（香爐、東側邊界牆）回報 1 | `vehicles::world::tests::hitting_a_wall_reports_a_bump`、`hitting_the_boundary_wall_reports_wall` |
| 車撞樹回報 2 | `vehicles::world::tests::hitting_a_tree_reports_tree` |
| 兩車互撞兩台都回報 3，清除後歸 0 | `vehicles::world::tests::two_cars_colliding_both_report_car` |
| 同一間隔多個接觸取力最大者、廣播後重新計算 | `vehicles::world::tests::strongest_contact_in_an_interval_wins` |
| 步行者推空車不設 bump | `vehicles::world::tests::walker_contact_does_not_set_bump` |
| 非廣播步的撞車在下一則 `cars` 幀為 3，之後歸 0 | `room::vehicle_tests::a_bump_on_a_non_broadcast_step_still_reaches_the_next_cars_frame` |
| 樹的數量與位置與 `layout.ts` 一致 | `world::tests::courtyard_trees_match_layout` |
| v1～v5 與 v7 的 `hello` 被拒 | `tests/websocket.rs` 的 `unsupported_version_then_close` |

### 廟會時段、遊戲區免撞與第 1 段稽核修正（2026-11-22，後端，計畫任務 18）

- **廟會時段**：`shared/vehicles.json` 的 `session`（`periodMs` 3600000、`openMs` 1800000、`offsetMs` 0）以伺服器 Unix 毫秒計，`(ms − offset) mod period < open` 為開放（`params.rs` 的 `session_open`），即每小時的前 30 分鐘。時段外 `claim` 與 `ride`（上車）回 `error session_closed`（在其他檢查之前），下車不受影響。房間的 10 Hz tick 偵測「開放 → 關閉」的那一刻：所有騎士下車，每台車立即開始淡出（`car` 的 `fadeAt` = 結束時刻，與下車時「`fadeAt` 是淡出開始時刻」同義），`fadeMs`（15 秒）後移除並廣播 `carGone`。`car`／`carGone` 事件送給全房（含殿內），`cars` 幀只送庭院。
- **時鐘**：`RoomConfig.session_clock`（`SessionClock::Wall` 預設、`Fixed { base_ms }` 給測試、`AlwaysOpen`）。環境變數 `VEHICLE_SESSION=always` 為永遠開放，給負載測試用（`loadtest --drivers` 的對象伺服器須這樣啟動，結果 JSON 的 `session_closed` 須為 0）；未設定為依真實時間，其他值啟動失敗。`fadeAt` 與時段用同一條時間軸（`Room::session_ms`，正式環境即 `now_ms()`）。
- **遊戲區免撞**：`booth.zone`（含邊界）內的步行者不會被撞飛。
- **補步**：物理 tick 改為 `MissedTickBehavior::Skip`，每次醒來依落後量補步（含本步）、最多 `maxCatchUpSteps`（3）步（`room.rs` 的 `catch_up_steps`）。原本的 Burst＋reset 在落後超過 100 ms 時只跑 1 步。
- 新增錯誤代碼 `session_closed` 已加入固定資料 `server/tests/protocol-v5.json`。

| 驗收項目 | 測試 |
| --- | --- |
| 時段邊界：0、1799999 開放；1800000、3599999 關閉；3600000 開放 | `params::tests::session_open_follows_period_and_open_window` |
| 遊戲區包含檔口、櫃台與三個停車位 | `params::tests::zone_contains_booth_counter_and_bays` |
| 時段外 claim／ride 回 `session_closed`，開放後可領 | `claim_and_ride_are_refused_with_session_closed_outside_the_window` |
| 時段結束：騎士下車、每台車 `fadeAt` = 結束時刻、15 秒後 `carGone`、之後 claim 被拒 | `closing_the_session_dismounts_riders_and_fades_every_car` |
| 遊戲區內不被撞、區外被同一台車撞 | `players_inside_the_game_zone_are_not_knocked` |
| 非廣播步的撞擊帶到下一則 `cars` 幀 | `a_bump_on_a_non_broadcast_step_still_reaches_the_next_cars_frame` |
| 落後 1 秒只補 3 步 | `catch_up_is_capped_at_three_steps_after_a_long_stall`、`catch_up_steps_counts_the_due_step_plus_missed_ones_up_to_the_cap` |
| 不指定車種連領到滿：各車種不超過 count，之後 `car_unavailable` | `claim_assigns_a_random_kind_and_never_exceeds_stock` |
| 殿內玩家收到 `car`／`carGone` 但收不到 `cars` 幀 | `cars_frames_only_reach_courtyard_players_but_car_events_reach_the_hall` |
| `VEHICLE_SESSION` 設定解析 | `config.rs` `defaults_and_invalid_settings` |

### 手動開關廟會 `fair`（2026-11-22，暫時的功能）

向下相容擴充，不升協定版本。**任何玩家都能按，沒有權限檢查**；正式上線前要拿掉或加上權限。

- 上行 `{ t:'fair', open: boolean }`（`open` 缺少或不是布林＝無效訊息）。限速與 `outfit` 共用額度。
- 房間記住 `fair_override = Some(open)`，之後 `session_is_open` 不看時鐘（也蓋過 `VEHICLE_SESSION=always`），直到房間結束或伺服器重啟；沒有「回到依時鐘」的指令。
- 下行 `{ t:'fair', open }` 廣播給同房所有人（含本人、不分場景）；有手動狀態、或伺服器設定為永遠開放（`VEHICLE_SESSION=always`，補 `open: true`；mock 的 `MOCK_SESSION=always` 相同）時，新進與恢復的連線在 `welcome` 之後補收一則。沒收過的客戶端依時鐘。手動關閉時，下車與淡出在處理 `fair` 的當下執行（`set_fair` 呼叫 `check_session`），不等下一個 tick。
- 手動關閉沿用時段結束的處理（下一個 tick 的 `check_session`：騎士下車、每台車開始淡出）。
- 測試：`fair_override_closes_and_reopens_the_session_for_everyone`、`fair_reopen_claim_close_between_ticks_still_fades_the_car`、`always_open_session_sends_fair_open_after_welcome`；固定資料 `protocol-v5.json` 有效與無效的 `fair`。前端按鈕在庭院的廟會倒數標籤上方（`ui/RidePanel.vue`），mock 伺服器同規則。

### 演武場場景與佈置 `arena`（2026-11-29）

向下相容擴充，不升協定版本。設計見 `docs/superpowers/specs/2026-11-29-arena-zone-design.md`。

- 場景 `arena`（`world.rs` 的 `ARENA`，`ZONES` 第三筆）：可走範圍 x ±18、z ±12，沒有障礙物；`spawn` (0, -10, heading 0)。數值抄自前端 `world/zones.ts`，改時兩邊與 mock 一起改。
- 出入口：庭院山門前的可走範圍南緣（x ±2.2、z 17.2～18）→ 演武場 (0, -10, 0)；演武場北側（x ±2.2、z -12～-11.3）→ 庭院 (0, 15.8, π)。場景切換驗證沿用 `switch_zone`（依出入口表）。車輛只在庭院，不受影響。
- 佈置編號 `0..ARENA_LAYOUT_COUNT-1`（目前 5：空場、足球、羽球、籃球、排球；`protocol.rs` 與前端 `protocol.ts` 各一份，由固定資料的 `arenaLayoutCount` 鎖住；mock 另有一份手動同步；新增只能加在尾端）。
- 上行 `{ t:'arena', layout: n }`：不是範圍內的整數＝無效訊息。限速與 `outfit`、`fair` 共用額度。
- 房間記住 `arena_layout`（預設 0）。只接受**目前在演武場**的玩家送的、且與目前不同的值，否則靜默丟棄。演武場沒人時也保留，房間結束或伺服器重啟歸零。**任何在場內的玩家都能切，沒有權限檢查**（與 `fair` 一樣是暫時的做法）。
- 下行 `{ t:'arena', layout }` 廣播給同房所有人（含本人、不分場景）；佈置不是 0 時，新進與恢復的連線在 `welcome` 之後（`fair` 補送之後）補收一則。
- 佈置這一版只有外觀：伺服器不知道佈置裡有什麼，也沒有佈置專屬的障礙物。
- 測試：`courtyard_gate_leads_to_arena_and_back`、`arena_layout_broadcasts_to_the_whole_room`、`arena_layout_ignored_from_outside_the_arena`、`arena_layout_same_value_is_not_rebroadcast`、`arena_layout_is_replayed_after_welcome`、`arena_layout_range`。

### 演武場比賽：球、隊伍、計分與足球（2026-11-29，後端工作指令）

向下相容擴充，**不升協定版本**（維持 v6）。設計見 `docs/superpowers/specs/2026-11-29-arena-sports-00-foundation-design.md`（共用基礎）與 `…-01-football-design.md`（足球）。前端、mock 與共用固定資料已經完成，**參考實作是 TypeScript**：遇到文件與程式不一致，以下列檔案為準，Rust 逐行對照。

| 要對照的 TS | 內容 | Rust 放哪裡 |
|---|---|---|
| `web/src/game/world/ball.ts` | `stepBall`、`ballAtRest`、常數 | `server/src/ball.rs` |
| `web/src/game/world/courts.ts`、`shared/balls.json` | 足球場的碰撞形狀、球的參數 | `server/src/sports/`（參數讀 `shared/balls.json`，比照 `vehicles/params.rs`） |
| `web/src/game/world/sports/types.ts`、`football.ts` | `PlayerView`、`Sport`、`Football`、`dribble` | `server/src/sports/mod.rs`、`football.rs` |
| `web/src/game/world/sports/match.ts` | 比賽主機：開關、比分、時間、補步、送幀的節奏 | `server/src/sports/mod.rs` 的 `Match`，由 `room.rs` 持有 |
| `web/src/game/net/binaryFrame.ts` 尾端 | `balls` 幀 | `server/src/protocol.rs` |
| `web/scripts/mock-server.mjs` 的比賽部分 | 房間層的行為（誰收得到、何時清隊伍、限速） | `server/src/room.rs`、`connection.rs`、`rate_limit.rs` |

**與設計文件不同、以程式為準的地方**（都已寫回設計文件或在此註明）：

- 比賽有時間限制（足球 5 分鐘），`match` 帶 `endsAt`；時間到比分高的贏，相同 `winner: 2`。
- 隊伍外觀是衣服顏色，純前端，伺服器不用管。
- 帶球：沿「玩家 → 球」方向的速度取 `max(球原本的, 玩家速度 × 1.15, 0)`，不是直接設成玩家速度的分量（剛踢出去的球不會被踢的人拉回來，所以不需要「踢完暫時不能帶球」的計時）。
- 進球後的 2 秒，球**繼續模擬**（滾進網裡停下）但碰不到、不再判進球，不設凍結旗標；回到中圈後才凍結 1 秒。
- 踢球的延遲補償：由新到舊找軌跡，用第一個踢得到的點（通常就是現在的位置）。
- `hold`（拿在手上的器材）這一包不做，羽球時再加。

#### 第 1 段：純函式與固定資料（不碰房間，全部可以離線測）

1. `ball.rs`：`step_ball`、`ball_at_rest`。只用加減乘除與 `sqrt`，運算順序與 TS 完全相同（浮點結果才會一致）。測試讀 `server/tests/ball-script.json`：先比對檔案裡的 `params`、`court` 與 Rust 自己的常數相同，再逐案重播，容許誤差 1e-6，事件（哪一步、`ground`／`net`／`crossX`）要完全相同。
2. `sports/football.rs`：`Football`（`step`、`action`）與 `dribble`。時間一律以步數計，不讀時鐘。測試讀 `server/tests/football-script.json`（格式與重播規則寫在檔案的 `_comment`），容許誤差 1e-6，`acks`、`outcomes` 完全相同。`sin`／`cos` 只出現在踢球方向，誤差在容許範圍內。
3. `protocol.rs`：
   - `ACTIONS` 尾端加 `kick`、`hit`、`shoot`、`grab`（編號 7～10，`world.rs`）；`action_duration_ms` 補 `kick` 400、`hit` 450、`shoot` 500、`grab` 300，都不是定點動作。
   - 上行 `{t:"match", on: bool}`、`{t:"team", team: 0..=2}`（`TEAM_COUNT = 3`，由固定資料 `teamCount` 鎖住；範圍外或不是整數＝無效訊息）。
   - 下行 `match`（`on`、`layout`、`score: [u8; 2]`、選填 `endsAt`、選填 `winner`）、`score`（`score`、`side`、選填 `by`、選填 `target`、`reason`）、`team`（`id`、`team`）。選填欄位沒有值時**不要輸出**（不是 `null`）。`PlayerSnapshot` 加 `team`（一律輸出）。
   - `balls` 幀（幀型 0x05）：表頭 6 bytes（幀型、球數 k ≤ 4、伺服器時間低 32 位元 LE），每顆球 16 bytes（球號、旗標 bit 0 被持有／bit 1 凍結、持有者 n 或 0xFF、保留 0、x i16 公分、y u16 公分、z i16 公分、vx／vy／vz i16 公分每秒並夾在 ±3000）。四捨五入同 `moves`（.5 遠離零）。
   - 固定資料 `server/tests/protocol-v6.json` 已更新：`teamCount`、`server`／`client`／`invalid` 的新訊息、`binary.action.codes`（11 個）、`binary.balls.valid`／`invalid`、`binary.invalid` 的未知幀型改成 0x06、`actionData`。`tests/protocol.rs` 要全部通過。

#### 第 2 段：踢著玩——房間整合（球、隊伍、開關、運動動作）

1. **隊伍**：每位玩家 `team: u8`（預設 0）。上行 `team` 只接受人在演武場、與目前不同的值；限速同 `outfit`（獨立的桶）。接受後 `{t:"team", id, team}` 廣播給同房所有人（含本人、不分場景）。玩家**離開演武場**（`zone` 換場景）或**連線一斷**（不等斷線保留期）時，`team ≠ 0` 就清成 0 並廣播。以 `resumeToken` 恢復後是 0。
2. **比賽開關**：房間持有一個 `Match`。上行 `match` 只接受人在演武場、與目前狀態不同的請求；`on: true` 還要目前的 `arena_layout` 有規則（目前只有 1 足球），否則靜默丟棄。限速與 `fair`、`arena` 共用。狀態改變時把 `match` 廣播給同房所有人。`set_arena` 改佈置之前，比賽進行中就先結束並廣播 `match`（`on: false`，沒有 `winner`），再廣播 `arena`。
3. **模擬**：`run` 另開一個 60 Hz 的 `interval`（不和碰碰車的 30 Hz 共用）。沒有比賽時一進來就返回——不模擬、不送任何球的幀。有比賽時照 `Match::tick`：補到現在、一次最多 6 步、再多就丟掉時間。
   - 規則看到的玩家（`PlayerView`）：人在演武場、在線、沒有在開車，依短編號由小到大。**速度**由最近兩筆位置與時間差推得（`stop`、或超過 300 ms 沒有新位置＝0；兩筆相隔不到 20 ms 沿用上一次的值；大小上限 4 m/s）。**位置**＝最後一筆位置＋速度 × min(距離上一筆的時間, 0.15 秒)（位置約 10 Hz 才更新，不外插的話球會被一跳一跳地推）。
4. **`balls` 幀**：只送給人在演武場的在線玩家。球在動時每 2 步一則（30 Hz），所有球都靜止、凍結或被持有時每 30 步一則（2 Hz）；開賽後的第一步一定送一則（否則開賽後半秒看不到球）。節奏照 `Match::tick` 的 `sendBalls`。背壓比照 `cars`（`try_send`，滿了就丟這一則）。
5. **運動動作**（`kick`／`hit`／`shoot`／`grab`）：
   - `data` 驗證（`connection.rs` 目前是「非空就不支援」）：這四個動作可以沒有 `data`、空物件、或只有一個鍵 `dir` 且值是有限數字（缺少當 0）；其他內容、以及其他動作帶非空的 `data`，照舊回 `ack { ok: false, reason: "unsupported_data" }`。案例在固定資料的 `actionData`。
   - **另開一個限速額度**：每秒 4 則、突發 4 則，被規則拒絕的也算；`jump` 與參拜動作仍用原本的額度。
   - `reqId` 去重照舊。人不在演武場或沒有比賽回 `ack { ok: false, reason: "no_match" }`。否則交給 `Match::action`：回 `None` 就 `ack ok` 並照一般動作廣播 `action` 幀（同場景）；回原因就 `ack { ok: false, reason }`（`no_team`、`out_of_reach`、`wrong_sport`），**不廣播**。`ack` 在規則套用之後送出，所以 `ack ok` 代表已經踢到。
   - 運動動作不寫進玩家快照的 `action`（不是定點動作，重連不必補播）。

#### 第 3 段：正式比賽——計分、勝負、時間

1. **得分**：`Football::step` 回報 `Outcome::Score` 時，該隊加一分（上限 255），把 `score` 廣播給同房所有人。`by` 是玩家 id（不是短編號）。
2. **獲勝**：分數到達 `target`（足球 5）就結束，`match`（`on: false`）帶 `winner`（0 龍、1 虎）。
3. **時間**：開始時 `ends_at = 現在 + 5 分鐘`（伺服器 Unix 毫秒），`match`（`on: true`）帶 `endsAt`。照牆上時鐘走，進球後的等待不停錶。時間到就結束，`winner` 是比分高的一方，相同是 2。
4. **沒人看就結束**：演武場連續 120 秒沒有在線玩家，比賽結束（沒有 `winner`）。房間結束時一併清掉。
5. **補送**：比賽進行中，新進與恢復的連線在 `welcome` 之後（`arena` 補送之後）補收一則目前的 `match`（含 `endsAt` 與目前比分）。`welcome`／`join` 的快照帶每個人的 `team`。
6. **指標**（比照既有的 `metrics.rs`）：進行中的比賽數、`balls` 幀被背壓丟棄的數量。

#### 驗收

- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test` 通過。
- 固定資料：`ball-script.json`、`football-script.json`、`protocol-v6.json`（含 `binary.balls`、`actionData`、`teamCount`、新的動作編號）全部通過，Rust 自己的場地與參數常數和固定資料相同。
- 房間測試至少涵蓋（名稱可以自己取）：只有在演武場的人能選隊／開賽；空場不能開賽；切換佈置會先結束比賽；沒有比賽時不送 `balls`；`balls` 只送給演武場的人；`match`／`score`／`team` 送給全房；離開演武場與斷線會清隊伍並廣播；觀戰者踢球回 `no_team`；背對球回 `out_of_reach` 而且不廣播動畫；非法 `data` 回 `unsupported_data`；運動動作用自己的限速額度、不影響參拜動作；進球會加分、到 5 分結束並帶 `winner`；時間到平手帶 `winner: 2`；演武場沒人 120 秒後結束；比賽中重連會補收 `match`。
- 與前端對接：`VITE_WS_URL` 指向 Rust 伺服器，兩個視窗進演武場、換成足球、各選一隊、開始比賽，走一遍 `…-00-…` 與 `…-01-…` 兩份設計文件的驗收清單；行為要與 `npm run mock` 相同。
- 負載條件照 `AGENTS.md` 附上（一個房間一場比賽、演武場 N 人時的 CPU 與下行流量；`balls` 幀每人約 30 × 22 bytes ≈ 0.7 KB/s）。

#### Rust 實作與驗證（2026-11-29）

三段均已接入 Rust 房間。足球的規則與計時在 [sports/football.rs](../server/src/sports/football.rs) 與 [sports/mod.rs](../server/src/sports/mod.rs)。房間在比賽中才啟用獨立的 60 Hz 定時器。運動動作在房間完成 `reqId` 去重後才扣該玩家的額度，命中和拒絕都會快取回覆。進行中的場數可查 `temple_matches`；球幀因佇列已滿而丟棄時，計入 `temple_dropped_total{t="balls"}`。

| 查核項目 | 實際結果 |
| --- | --- |
| 共用固定資料 | Rust 比對整份球參數與場地形狀後重播 11 組物理案例、12 組足球案例。協定測試核對 JSON 往返、選填欄位省略、動作編號、球幀位元組與無效輸入；前端對應的 4 個測試檔共 103 項通過。 |
| 規則邊界 | 高度恰為 1.0 公尺時踢不到，0.999 公尺時可踢。進球判定在最後觸球後第 600 步仍可署名，第 601 步起省略進球者。 |
| Rust 工具鏈 | macOS、Rust 1.95.0，`cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings` 與 `cargo test --locked` 通過，共 262 項測試。 |
| 前後端對接 | 桌面 Chrome 雙視窗分別連到 Rust 與 mock 驗證選隊、開賽、背向踢球、進球、重新整理與切換場地。Rust 人為增加單程 150 ms 延遲後仍能踢進球，兩個新版視窗均收到 0 比 5、虎隊獲勝結果。既有 v6 前端同場觀戰可繼續運作。 |
| 實時計時 | Chrome 觀戰一場完整五分鐘，於伺服器截止後約 67 ms 觀察到「平手 0 : 0」橫幅。另一房在演武場無人、庭院仍有人時，實際等待 120 秒收到無勝方的結束訊息；重新入場是觀戰狀態。時間到且有領先方由 Rust 自動測試覆蓋。 |
| 慢速接收與重連 | 測試填滿單一連線佇列，確認只丟球幀、增加計數且保留連線。另以本機迴路讓同房 50 條 WebSocket 同時重連，50 人都保有原身分、房號，並補收到目前的比賽。 |

**單房負載抽測**（macOS、Apple M5、Rust release、本機 WebSocket 迴路）。16 條連線全部在演武場，單場比賽、每人可見其餘 15 人。1 人踢球、15 人觀戰，取樣期間沒有移動輸入。CPU 以整個伺服器程序累積 CPU 時間除以牆鐘時間，100% 為一個核心；下行計應用層酬載。

| 狀態 | 取樣時間 | 每人球幀率 | 每人球幀下行 | 全房總下行 | 伺服器 CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| 開賽後球靜止（含首幀） | 12.00 秒 | 2.08 Hz | 45.8 B/s | 1.23 KB/s | 0.33% |
| 踢出後球在動 | 2.00 秒 | 29.94 Hz | 658.7 B/s | 10.54 KB/s | 1.00% |

CPU 取樣精度為 0.01 秒，動球數字是短時間觀察值。另有一條連線在動球期間暫停讀取 1.5 秒，恢復後 16 人的累計球幀數一致。正式 Linux VPS 與手機持續遊玩尚未實測。

### 演武場比賽：羽球與 `hold`（2026-11-29，後端工作指令）

向下相容擴充，不升協定版本。設計見 `docs/superpowers/specs/2026-11-29-arena-sports-03-badminton-design.md`。做法同足球那一包：**TypeScript 是參考實作**，Rust 逐行對照，固定資料鎖住結果。固定資料與規則數值不要手改，要改請告訴前端由 TS 重新產生。

| 要對照的 TS | 內容 | Rust 放哪裡 |
|---|---|---|
| `web/src/game/world/sports/badminton.ts` | `Badminton`（拿／放球拍、擊球、發球、得分）與常數 | `server/src/sports/badminton.rs` |
| `web/src/game/world/courts.ts` 的 `BADMINTON`、`BADMINTON_COURT`；`shared/balls.json` 的 `shuttle` | 場地形狀、發球位、球拍架位置、羽毛球參數 | `server/src/sports/court.rs` |
| `web/src/game/world/sports/match.ts` | `SPORTS[2]`（21 分、10 分鐘）；`tick` 把規則回報的 `hold` 原樣放進 msgs | `server/src/sports/mod.rs` |
| `web/src/game/world/sports/types.ts` | `PlayerView.jumped`、`Outcome` 的 `hold` | 同上 |
| `web/scripts/mock-server.mjs` 的 hold 部分 | 房間層：`hold` 的保存、廣播與清除時機、`jumped` | `server/src/room/arena.rs` |

**與設計文件不同、以程式為準的地方**：

- 球拍是 8 支的**共用池**，不分架：靠近任一個球拍架（1.5 公尺內）都能拿或放，池子空了回 `empty`。規則自己記「誰手上有拍」。
- 出球初速由算式 `shotSpeed(kind, d, y)` 直接算出（依種類、擊球點離網的距離與高度；只有加減乘除與夾值），不做落點反推的迭代。瞄準輔助是把方向往對方半場中心拉 30%。
- 同一隊在上一次擊球後不到 30 步（0.5 秒）內再擊到球，回 `out_of_reach`（不失分）；滿 30 步之後才判連擊 `fault`。
- 規則回報的 `hold`（`item ≠ 0`）到達時，玩家若已不在演武場就丟棄，不可把球拍塞回離場的人手上。
- 發球方 480 步沒發球時：對方有人持拍（在 `players` 清單裡、而且在規則的持拍名單裡）才**把發球權換給對方**（球移到對方的發球位、重新倒數）；對方沒人持拍就只重新倒數，球不動。不是讓對方到發球方的位置代發。
- 發球一律用最大力（`shotSpeed('lift', SHOT_FAR, y)`），不看發球位離網多遠；方向不看 `dir`，直接朝對方半場中心（2026-12-23）。
- 發球方有隊員在 `players` 清單、但沒人持拍時，480 步的倒數先不開始，每一球最多等 1800 步（`SERVE_ARM_STEPS`，2026-12-23）；發球方沒有隊員就不等。
- 落地以「球心高度 ≤ 半徑」判斷，不用 `ground` 事件（羽毛球落地很慢時不會觸發彈跳事件）。
- 每一分結束後球**繼續模擬**到停住（不凍結），120 步後才到得分方的發球位懸停（凍結旗標為 1，但發球時打得到）。
- `grab` 產生的 `hold` 結果排入佇列，在**下一次 `step`** 回報（所以 `ack ok` 比 `hold` 廣播早最多一步）。
- 不在 `players` 清單裡的持拍者（離開演武場、斷線），下一步就從規則的持拍名單移除，球拍回到池子。

#### 第 1 段：純函式與固定資料

1. `Match` 要能容納第二種運動（目前 `football: Option<Football>` 寫死）：改成能分派到足球或羽球的形式（enum 或 trait 都可以），`start` 依 `layout`（1 足球、2 羽球）建立；獲勝分數與比賽長度依運動（足球 5 分／5 分鐘，羽球 21 分／10 分鐘）；`ball_at_rest` 用該運動的球參數。足球的行為與固定資料不可變。
2. `sports/badminton.rs`：逐行對照 `badminton.ts`。測試讀 `server/tests/badminton-script.json`（格式與重播規則在檔案的 `_comment`；比足球多了 `jumped`、`remove`，`outcomes` 有 `score` 與 `hold` 兩種），容許誤差 1e-6。
3. `ball-script.json` 的格式擴充了：每個案例可指定 `kind`（省略為 football），頂層的 `params`／`court` 同時帶足球與羽球兩種。既有足球案例的數值不變。Rust 的重播測試要跟著改，並比對兩種球的參數與兩個場地的常數。
4. 協定：下行 `{ t:"hold", id, item }`（`item` 是 u8：0 沒有、1 羽球拍）；`PlayerSnapshot` 加 `hold`（一律輸出）。`protocol-v6.json` 已加有效與無效的向量。沒有新的上行訊息、沒有新的二進位幀。

第 1 段已完成。Rust 與前端共用的 24 組羽球規則、12 組足球規則與 18 組球體物理案例均通過，協定 v6 的有效與無效向量也已驗證。另有比賽層測試從拿拍、發球走到第 21 分，檢查開賽時限、下一步的 `hold` 及勝方。

#### 第 2 段：房間整合

1. 每位玩家 `hold: u8`（預設 0），進快照。`Match::tick` 回報 `hold` 時，設到玩家身上並廣播給同房所有人（不分場景）。
2. **清除 `hold`**（≠ 0 就設成 0 並廣播 `item: 0`）：玩家離開演武場、連線一斷（不等保留期）、以及**比賽結束**——不論是按鈕、切換佈置、時間到、分出勝負或演武場沒人，只要比賽從進行變成結束，就清掉所有人的 `hold`。順序：先廣播 `match`（結束），再廣播各個 `hold` 0。以 `resumeToken` 恢復後手上是空的。
3. `PlayerView.jumped`：`jump` 動作被接受時記下時刻；組 `PlayerView` 時，距離最近一次 `jump` 不超過 650 ms 為 true。
4. 運動動作 `hit`、`grab` 走既有的運動動作路徑（去重 → `data` 驗證 → 運動限速 → 是否在演武場 → 規則），不用另外寫。規則會回的拒絕原因多了 `no_racket`、`empty`。

#### 驗收

- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test` 通過；`badminton-script.json`、擴充後的 `ball-script.json`、`football-script.json`、`protocol-v6.json` 全部通過。
- 房間測試至少涵蓋：羽球佈置可以開賽、`endsAt` 是 10 分鐘後；拿拍後全房收到 `hold` 且進快照；沒拍擊球回 `no_racket`；第 9 個人拿拍回 `empty`；離開演武場、斷線、比賽結束（每一種結束方式）都會清 `hold` 並廣播，順序在 `match` 之後；`jump` 後 650 ms 內 `jumped` 為 true；足球的既有測試不變。
- 與前端對接：兩個視窗連 Rust 伺服器，換成羽球、各選一隊、開賽、各拿一支球拍對打，走一遍設計文件 03 的驗收清單（第 6 項「8 支都被拿走」可用測試代替）；行為與 `npm run mock` 相同。

#### 第 2 段實作與驗證（2026-11-30）

玩家持拍狀態進入 `welcome` 與 `join` 快照，拿放拍時整房都會收到更新。離開演武場與斷線立即歸還；若在下一個模擬步前就重連或重新進場，會移除舊的持拍資格與待送事件。按鈕、換佈置、時間到、21 分與空場逾時共用同一個結束通知，先廣播 `match`，再逐人廣播 `hold` 歸零。只有接受的新 `jump` 會更新起跳時間，滿 650 毫秒仍可打高球。

- Rust 格式檢查、Clippy 與 269 項測試通過。房間測試涵蓋跨場景廣播、8 支球拍用盡、五種結束方式的訊息順序、快速重連、慢速接收者在廣播期間斷線，以及跳躍截止時間。
- 前端 7 個相關測試檔共 208 項通過。桌面 Chrome 雙視窗分別連本機 Rust 與 mock，驗證沒拍提示、拿放拍、雙方回擊、出界、同隊連擊，以及打滿 21 分後雙方清拍。持拍時重新整理，恢復快照保有對方的球拍；對方持拍離場後，場內的球拍數回到 8 支。

### 演武場比賽：排球（2026-11-30，後端工作指令）

向下相容擴充，不升協定版本，**沒有新的訊息、幀或動作**（沿用 `hit`）。設計見 `docs/superpowers/specs/2026-11-29-arena-sports-02-volleyball-design.md`（開頭的「實作時的調整」以程式為準）。做法同羽球：TypeScript 是參考實作，固定資料不要手改。

| 要對照的 TS | 內容 | Rust 放哪裡 |
|---|---|---|
| `web/src/game/world/sports/volleyball.ts` | `Volleyball`（發球、擊球、三次觸球、落地得分）、`shotSpeed`、常數 | `server/src/sports/volleyball.rs` |
| `web/src/game/world/courts.ts` 的 `VOLLEYBALL`、`VOLLEYBALL_COURT`；`shared/balls.json` 的 `volleyball` | 場地、發球位、球的參數 | `server/src/sports/court.rs` |
| `web/src/game/world/sports/match.ts` | `SPORTS[4]`：佈置 **4**（不是 3，3 是籃球）、25 分、10 分鐘 | `server/src/sports/mod.rs` |

和羽球的差別（其餘結構相同，可以對照 `badminton.rs` 寫）：

- 不用器材：沒有 `grab`、沒有持拍名單、不回報 `hold`。`hit` 以外的動作回 `wrong_sport`。
- 發球權交換的條件是「對方有隊員在 `players` 清單裡」，不是持拍。
- 同一隊可以連擊三次（`touches`），第四次才是 `fault`；0.5 秒寬限期內的再擊回 `out_of_reach` 而且**不算一次觸球**。對方擊球後 `touches` 從 1 重新算。
- 出球：`shotSpeed` 用 `arc()`（兩次 `sqrt`）。球種的判斷順序：發球 → **短傳 `pass`**（出手方向朝對方那一邊的分量 `forward` < 0.3；龍隊 `forward = −sin(dir)`、虎隊 `+sin(dir)`，用瞄準輔助之前的方向算）→ 扣球（高度 ≥ 2.6 **而且**離網 ≤ 2）→ 墊球（高度 < 1.3）→ 傳球。短傳與扣球不做瞄準輔助；短傳也算一次觸球。
- 落點剛好在 `x = 0` 算虎隊半場（`x > 0` 才是龍隊半場）。
- 可及範圍：水平 1.3、高度 0.2～2.6（跳起來到 3.1）。

只有一段：

1. `volleyball.rs` 與場地常數；測試讀 `server/tests/volleyball-script.json`（格式同 `badminton-script.json`，沒有 `hold`），容許誤差 1e-6。
2. `ball-script.json` 會再多 `volleyball` 的參數、場地與案例（格式不變），重播測試跟著比對第三種球。
3. `Match` 加第三種運動。房間不用改（`jumped`、運動動作、清除時機都已經有了）；加一條房間測試確認佈置 4 可以開賽、佈置 3 還不行。

驗收：三個 cargo 指令通過；`volleyball-script.json` 與擴充後的 `ball-script.json` 通過，其餘固定資料不變；兩個視窗連 Rust 伺服器對打，行為與 `npm run mock` 相同。

#### Rust 實作與驗證（2026-11-30）

佈置 4 使用排球規則，先得 25 分或滿 10 分鐘結束。房間測試驗證佈置 3 無法開賽，佈置 4 可開賽並帶正確截止時間。比賽層測試從龍隊落後 23 比 24 開始，驗證追平後繼續、25 比 24 時宣告龍隊獲勝。

- 固定資料重播通過 19 組排球規則與 7 組排球物理案例，另核對排球參數、網面及網柱。規則測試逐步比對動作回覆、得分事件、球的位置與速度，包括同隊第三次觸球可過網、第四次失分與跳躍扣球。
- 桌面 Chrome 雙視窗分別連本機 Rust 與 mock。在兩種伺服器上，龍隊發球、虎隊回擊後，兩個視窗都收到對方的擊球動作及相同的 0 比 1 比分，得分者都是虎隊回擊的玩家。

### 演武場比賽：籃球（2026-11-30，後端工作指令）

向下相容擴充，不升協定版本，**沒有新的訊息、幀或動作**：沿用 `grab`、`shoot`（動作編號 10、9，已在表裡）與 `hold`（`item` 多一個值 2 = 籃球）。設計見 `docs/superpowers/specs/2026-11-29-arena-sports-04-basketball-design.md`（開頭的「實作時的調整」以程式為準）。做法同前三包：TypeScript 是參考實作，固定資料不要手改。

| 要對照的 TS | 內容 | Rust 放哪裡 |
|---|---|---|
| `web/src/game/world/ball.ts` | `Court` 多了 `rings`（水平圓環）與 `boxes`（軸對齊方塊），`StepEvents` 多了 `ringDown`、`rim`、`board` | `server/src/ball.rs`、`sports/court.rs` |
| `web/src/game/world/sports/basketball.ts` | `Basketball`（撿球、抄球、投籃、傳球、掉球、進球）、`shotFor`、`isThree`、常數 | `server/src/sports/basketball.rs` |
| `web/src/game/world/courts.ts` 的 `BASKETBALL`、`BASKETBALL_COURT`；`shared/balls.json` 的 `basketball` | 籃框、籃板、籃架柱、三分線、球的參數 | `server/src/sports/court.rs` |
| `web/src/game/world/sports/types.ts`、`match.ts` | 得分結果多了選填的 `points`；`SPORTS[3]`：佈置 3、30 分、10 分鐘 | `server/src/sports/mod.rs` |

和前三種運動不一樣、要特別注意的地方：

- **球的物理新增兩種形狀**，放在網之後、穿越平面之前，順序是**方塊 → 圓環**；最後（穿越平面之後）才判 `ringDown`。
  - 方塊：先做掃掠檢查——這一步球心沿 x 穿過方塊的中面，而且穿過點的 y、z 在方塊範圍內（含邊界），就把球放在進來的那一面（`minX − R` 或 `maxX + R`）、`vx` 朝板內時以方塊的 `restitution` 反彈、回報 `board`，**這個方塊不再做最近點檢查**。沒有掃掠命中才看球心到方塊最近點的距離（< R 才碰）；球心剛好在方塊裡（距離 < 1e-9）時法線取 +y、從板頂推出去。
  - 圓環：球心到環上最近點（管心）的距離 < 管半徑 + 球半徑才碰；球心在環的軸上（水平距離 < 1e-9）不碰。反彈用圓環自己的 `restitution`。
  - `ringDown`：這一步開始時球心高於環面（`py > y`）、結束時不高於（`b.y ≤ y`），線性內插的穿過點離環心 < `R`。回報第幾個環（`rings[0]` 是 +x 的），一步最多一個。
  - 固定資料裡這三個事件**只在發生時才有欄位**，`rings`／`boxes` 在其他三個球場的 `court` 裡是省略的（Rust 用 `#[serde(default)]` 之類）。既有 25 個案例與三個球場的資料沒有變。
- **得分不一定是 1 分**：規則回報的得分結果帶 `points`（籃球 2 或 3；其他運動不帶，當 1）。`Match` 把比分加上 `points`（上限 255），達到目標分數（≥ 30）就結束。下行的 `score` 訊息格式不變（不帶 `points`）。足球、羽球、排球的固定資料裡沒有 `points`。
- **亂數要能注入**：`Basketball` 建構時拿一個回傳 [0, 1) 均勻亂數的來源。抄球用 1 個（< 0.4 成功），投籃（不是傳球）依序用 4 個：方向 2 個、力道 2 個，`(r1 + r2 − 1) × √6 × σ`。**只在真的要用時才取**（`out_of_reach`、保護期內的 `missed`、傳球都不取）。固定資料的 action 可帶 `rand` 陣列：每次 action 前把佇列清空再填入，佇列空了回 0.5（= 沒有誤差、抄球失敗）。正式執行用房間既有的亂數來源即可。
- **持球**：`hold` 的 `item` 2。持球時每一步把球放在持有者的 (x, 0.9, z)、速度等於持有者的速度，球的 `holder` 是持有者的短編號 `n`（`balls` 幀的旗標 bit 0 與 holder byte，編碼已經有了）。持球中的球算「安靜」（2 Hz 送幀），同 `match.ts` 的 `quiet` 判斷。
- **`hold` 的回報**：撿到、抄到（先被抄者 0、再抄球者 2）、投籃、傳球、持球滿 600 步掉球，都由規則排進佇列、**下一次 `step`** 回報。持球者不在 `players` 清單（離場、斷線）時規則只把球放掉、**不回報** `hold`，由房間既有的清除邏輯處理。
- **掉球**（持球上限、持球者不在清單）：球從持球位置以 1 m/s 朝中圈 (0, 0) 滾（離中心 < 1e-9 時 `vx = +1`），`vy = 0`。
- **抄球保護只在抄到時設定**（90 步），撿起沒人持有的球會把它清成 0。
- **投籃或傳球**看的是「出手點（持有者前方 0.3 公尺）到對方籃框」的方向與 `dir` 的夾角（cos ≥ 0.5 是投籃）；龍隊的對方籃框在 −x。出手點離框心不到 0.8 公尺時退到 0.8 公尺。三分看的是持有者腳下的位置。
- **進球**：`ringDown` 的環是 0（+x）時只有虎隊的投籃者得分、是 1 時只有龍隊的。不論算不算分，球都進入 150 步的死球期（照物理彈跳、不能撿），之後回中圈。沒人持有的球連續 300 步都不低於 1.6 公尺也回中圈。
- 拒絕原因多一個 `no_ball`（沒持球按投）。`kick`、`hit` 回 `wrong_sport`。

可以分兩段（第 1 段完成後我先稽核）：

1. **物理與規則**：`ball.rs` 的圓環、方塊與三個事件；`basketball.rs`；`Match` 加第四種運動與 `points`。測試讀 `server/tests/basketball-script.json`（40 個案例，格式與重播規則在 `_comment`，比排球多了 `rand`、`remove`、`hold` 結果與 `points`，取樣帶 `holder`）與擴充後的 `server/tests/ball-script.json`（44 個案例，新增 19 個籃球的；頂層 `params`／`court` 多了 `basketball`），容許誤差 1e-6。
2. **房間整合**：亂數來源接上；`hold` 2 走既有的保存、廣播、清除路徑（應該不用改，確認沒有寫死 `item == 1` 的地方）；比賽結束時持球者的 `hold` 清成 0。房間測試：佈置 3 可以開賽、`endsAt` 是 10 分鐘後；撿球後全房收到 `hold` 2 且進快照；沒持球投籃回 `no_ball`；持球者離開演武場與斷線後 `hold` 清成 0、球變成沒人持有；比賽結束清 `hold`；投進之後比分加 2 或 3。

固定資料鎖不到、要讀碼對照的：各個邊界的等號方向（撿球 1.2、抄球 1.0、球高 1.6、錐形 cos 0.5、`SHOT_MIN_D` 0.8、三分的 6.6 與 6.75）；球穿過自己守的籃框或沒有投籃者時不算分但照樣死球；死球期間不再得分；卡住 300 步回中圈；撿球會清掉投籃者；亂數的取用次數與時機。這些在 `basketball.test.ts` 有單元測試可以對照。

驗收：三個 cargo 指令通過；`basketball-script.json` 與擴充後的 `ball-script.json` 通過，足球、羽球、排球、協定的固定資料不變；兩個視窗連 Rust 伺服器各選一隊對打（撿球、抄球、投 2 分與 3 分、傳球、持球 10 秒掉球、持球者斷線），行為與 `npm run mock` 相同。

#### 第 1 段稽核紀錄（2026-11-30）

- Rust 已重播全部 40 組籃球規則與 44 組球體物理案例（含 19 組籃球物理）。規則比對動作回覆、持有者短編號、持球事件、得分與球的軌跡；物理比對逐步事件與最終球狀態。定案的 JSON 直接作為測試輸入。測試依賴啟用 serde_json 的 `float_roundtrip`，讓籃板邊界的小數以與 JavaScript 相同的精度還原，再與 Rust 場地做精確比對。
- 佈置 3 在比賽層啟用 30 分、10 分鐘的籃球規則。測試從 28 分出手，分別驗證 30 與 31 分結束、最後一球的比分先於勝方訊息。另驗證持球時以 2 Hz 送幀、投籃與抄球的亂數消耗次數，以及無人得分的穿框仍進入死球期。
- 範圍到比賽層為止。舊排球房間測試移除了「籃球不可開賽」的斷言，保留佈置 4 開賽驗證。籃球房間生命週期、全房廣播與雙視窗對打在第 2 段驗收。

#### 第 2 段房間整合與驗證（2026-11-30）

房間沿用既有持物流程保存與廣播 `hold: 2`。重連或重新進場時，籃球規則會丟下該玩家仍持有的球，並取消該玩家待送的持球事件，涵蓋同一個模擬步內撿球、斷線又以原 ID 恢復的情況。

- 房間測試從佈置 3 開賽，核對 10 分鐘截止時間、空手投籃的 `no_ball`、持球者與庭院觀眾收到的 `hold`、新加入者的快照，以及結束比賽後先送 `match` 再清空持球。離場、斷線與快速重連均檢查球幀的持有者。計分測試經房間動作入口投籃，固定亂數以驗證場外觀眾收到正確的得分者、比分與兩分或三分原因。
- 桌面 Chrome 雙視窗分別連本機 Rust 與零機器人的 mock，以正式遊戲操作驗證撿球、抄球、側向傳球、兩分球、三分球、持球約 10 秒掉球及持球者斷線。兩種伺服器都在斷線後對另一個視窗送出清空持球的通知與無持有者的球幀。兩次瀏覽器驗證皆使用伺服器本身的亂數。

### 演武場比賽：躲避球（2026-11-30，後端工作指令）

向下相容擴充，不升協定版本。設計見 `docs/superpowers/specs/2026-11-29-arena-sports-05-dodgeball-design.md`（開頭的「實作時的調整」以程式為準）。做法同前四包：TypeScript 是參考實作，固定資料不要手改。這一包比前幾包多了協定與比賽主機的改動。

| 要對照的 TS | 內容 | Rust 放哪裡 |
|---|---|---|
| `web/src/game/net/protocol.ts` | `ARENA_LAYOUT_COUNT` 5 → 6；新的下行 JSON `round` | `server/src/protocol.rs` |
| `web/src/game/world/sports/dodgeball.ts` | `Dodgeball`（輪次、撿球、丟球、打中、出界、勝負）、`winnerOf`、`inInner`、常數 | `server/src/sports/dodgeball.rs` |
| `web/src/game/world/courts.ts` 的 `DODGEBALL`、`DODGEBALL_COURT`；`shared/balls.json` 的 `dodgeball` | 內場大小、球的起始位置、球的參數（沒有柱、網、框；天花板 8） | `server/src/sports/court.rs` |
| `web/src/game/world/sports/types.ts`、`match.ts` | 結果多了 `round` 與 `end`；`SPORTS[5]`：沒有獲勝分數、沒有時間限制、`canStart`；`startError`、`roundMessage`、`RoundMsg` | `server/src/sports/mod.rs` |
| `web/scripts/mock-server.mjs` 的開賽與 `round` 部分 | 開賽前檢查、開賽時與 `welcome` 之後補送 `round` | `server/src/room/arena.rs` |

#### 協定

- **佈置 5 是躲避球**：上行 `arena` 的 `layout` 接受 0～5，6 以上無效。固定資料的 `arenaLayoutCount` 已改成 6。
- **下行 `round`**（廣播給同房所有人，不分場景）：

  ```json
  { "t": "round", "no": 1, "attack": 0, "phase": "live", "at": 1764400000000, "countdownEndsAt": null, "hits": 12, "goal": 20, "elapsedMs": 83400, "times": [null, null], "goals": [null, null] }
  ```

  欄位一律輸出（`null` 也要寫出來）。`phase` 是 `countdown`、`live`、`waiting`。`at` 是送出那一刻的伺服器 Unix 毫秒（整數）；`countdownEndsAt` 只在 `countdown` 時是 `at + 規則回報的剩餘毫秒`，其他階段是 `null`。`times`／`goals` 的索引是進攻方（0 龍、1 虎）。`protocol-v6.json` 的 `server` 加了 4 則有效的、`invalid.server` 加了 16 則無效的（無效的那些是前端 decode 要拒絕的，Rust 只要能產生有效的那幾則）。
- `hold` 的 `item` 多一個值 3（躲避球）。動作沿用 `grab`、`shoot`，拒絕原因多一個 `not_attacking`。
- **開賽被拒**：只回給按的人一則 `{ t:"error", code:"need_teams", message }`，不廣播、不開賽。

#### 比賽主機（`Match`）要擴充的

- **一場比賽可以有多顆球**：躲避球有兩顆（球號 0、1），`balls` 幀帶兩筆，各有自己的 `holder`。「安靜」的判斷是**每一顆**都凍結、被持有或靜止才算（見 `match.ts` 的 `quiet`）。
- **沒有獲勝分數與時間限制**：`target` 0 表示不因比分結束、`durationMs` 0 表示 `match` 不帶 `endsAt`。演武場 2 分鐘沒人照舊結束。
- **規則回報的 `round`**：加上 `at` 與 `countdownEndsAt` 後廣播。**規則回報的 `end`**：以它的 `winner` 結束比賽（送 `match` off），同一步後面的結果不再處理。順序是最後一擊的 `score` → 帶齊兩輪結果的 `round` → `match` off → 各人的 `hold` 0。
- **`startError`**：開賽前以「此刻規則看得到的玩家」（同 `tick` 的 `players`）問規則能不能開始；躲避球要兩隊都至少一人，否則 `need_teams`。其他運動沒有條件。
- **`roundMessage`**：比賽開始時，接在 `match` 後面廣播一則（不然第 1 輪的倒數看不到）；比賽進行中的 `welcome`（含斷線恢復）之後，接在補送的 `match` 後面再補一則。只有躲避球有。
- 每次命中規則回報 `score`（`side` 是進攻方、`target` 是被打中的人、`by` 只有丟中時才有、`reason` 是 `hit` 或 `out_of_court`），比分照舊加 1。

#### 規則要注意的地方

- 時間全部以步數計；毫秒 = `floor(步數 × 50 / 3)`（整數運算）。倒數 180 步、保護 120 步、出界 120 步、每輪上限 36000 步、持球上限 600 步、閒置 1200 步。
- 一步之內的順序：取出佇列 → 兩輪都結束就直接回傳 → 階段轉換與計時（計時到上限就結束這一輪並回傳）→ 保護時間各減 1（減到 0 就移除）→ 依球號處理每顆球（持有中的跟著人；自由的球先跑物理、再看閒置、再看飛行中有沒有結束、最後才判打中）→ 刪掉不在場的人的出界計步 → 計時中才數出界。
- **打中的那一步算保護的第 1 步**（保護在設定之後的下一步才開始減），所以同一個人兩次命中最短相隔 239 步；固定資料有鎖。
- 打中或出界讓這一輪結束時，**這一步到此為止**：後面的球與出界判定都不處理。
- 目標次數在倒數結束、轉成計時的那一步決定，之後不變；倒數結束時有一隊沒人就進 `waiting`，兩隊都有人時：還沒決定過目標的重新倒數，已經在計時的直接繼續。
- 打中的條件看**打中那一刻**：階段是 `live`、丟的人出手時在外場而且他那一隊是進攻方、被打的人是防守方、站在內場（含線上）、不在保護時間內。不符合就當那個人不存在。玩家依清單順序檢查，一顆球一步最多打中一人。
- 人是圓柱：水平距離 ≤ 0.3 + 球半徑，球心高度在 `底 − 半徑` 到 `底 + 1.3 + 半徑` 之間（都含邊界）；`jumped` 時底是 0.4。
- 撿球取最近的一顆，一樣近取球號小的；防守方回 `not_attacking`，已經拿著一顆的回 `out_of_reach`。兩輪都結束之後所有動作回 `out_of_reach`。
- 掉球（持球上限、換隊、持球者不在清單）往**場外**滾：1 m/s、方向是遠離場地中心。持球者不在清單時不回報 `hold`；換隊與持球上限回報 `hold` 0；第 1 輪結束時對每個持球者回報 `hold` 0，第 2 輪結束時不回報（房間在比賽結束時自己清）。
- `winnerOf` 用交叉相乘、不做除法；平手是「差值嚴格小於 10 × 兩個目標的乘積」。

#### 固定資料

- `server/tests/dodgeball-script.json`（新，34 個案例）：格式同 `basketball-script.json`，差別寫在 `_comment`——沒有 `rand`；`expected.balls` 與每筆取樣的 `balls` 是兩顆球；結果有 `score`（帶 `target`）、`hold`、`round`（規則回報的狀態，含 `countdownMs`，沒有 `at`）、`end` 四種；案例可帶選填的 `sampleEvery`（省略為 30，有一個 38700 步的案例用 600）。
- `server/tests/ball-script.json`：共 50 個案例，新增 6 個躲避球的，頂層 `params`／`court` 多了 `dodgeball`；既有 44 個沒變。
- `server/tests/protocol-v6.json`：`arenaLayoutCount` 6、上行 `arena` 佈置 5 有效與 6 無效、`round` 的向量。
- 足球、羽球、排球、籃球、碰撞的固定資料沒有差異。

可以分兩段（第 1 段完成後我先稽核）：

1. **協定、規則與比賽主機**：`ARENA_LAYOUT_COUNT`、`round` 訊息的序列化、`dodgeball.rs`、`Match` 的多顆球、`round`／`end`、`startError`、`roundMessage`；三份固定資料通過。
2. **房間整合**：佈置 5 可以切換；開賽前檢查並回 `need_teams`；開賽時與 `welcome` 之後補送 `round`；`round` 廣播給全房；`hold` 3 走既有路徑。房間測試至少涵蓋：只有一隊時開賽只有按的人收到 `error`、比賽沒開始；兩隊都有人時開賽後全房依序收到 `match`、`round`；中途加入與斷線恢復在 `welcome` 之後收到 `match`、`round`；丟中後全房收到帶 `target` 的 `score`；持球者離場與斷線後 `hold` 清成 0；第 2 輪結束時 `round` 在 `match` off 之前。

固定資料鎖不到、要讀碼對照的（`dodgeball.test.ts` 有單元測試）：撿球 1.2 與球高 1.6 的等號方向；打中判定的各個邊界與內場線上；`winnerOf` 的各種組合；撞牆後不再算飛行中；同一步兩顆球都打中人；第 2 輪的 36000 步上限；閒置 1200 步的確切步數。

驗收：三個 cargo 指令通過；三份固定資料通過，其餘不變；兩個視窗連 Rust 伺服器各選一隊打完兩輪（倒數、撿球、丟中、內場丟不算、防守方不能拿、出界、換邊、結果橫幅、中途重新整理），行為與 `npm run mock` 相同。

第 1 段已通過稽核。Rust 的格式檢查、Clippy 與 283 項測試通過，涵蓋 34 個躲避球規則案例、50 個球物理案例與 v6 協定固定資料。比賽主機測試另驗證雙球送幀頻率，以及最後一擊依序送出 `score`、`round`、`match` 結束訊息。

第 2 段已完成。新增 4 項房間測試，涵蓋開賽條件、全房廣播、入房與重連補送、持球清除、結束順序、發送佇列已滿及同房 50 人恢復連線。三項 Cargo 檢查通過，共 287 項測試。本機以兩個獨立 Chromium 瀏覽器環境分別連 Rust 與 mock 打完兩輪，驗證倒數、撿球、內外場出手、防守方拒拿、出界、換邊、中途重新整理與結果橫幅。另在 Rust 連線雙向各加 150 ms 延遲，確認重新整理後能恢復回合並重新入隊。

### 玩家硬碰撞與每 tick 分離（2026-11-21，後端：Task 1～3）

本機驗證（Windows，rustc 1.95.0）通過 `cargo fmt --check`、`cargo clippy --locked --all-targets -- -D warnings` 和 `cargo test --locked`。後端共 213 項測試通過（合併 main 後；lib 155、gameplay 18、loadtest 2、logging 1、login 10、metrics 3、protocol 12、websocket 12）。另以本機迴路同時恢復滿房 50 條 WebSocket 連線，所有玩家都保有原本的身分與房間。

> **2026-12-01 更新：定點免推已取消。** 任何動作中的玩家都推得動，`RootedAction`、`ROOTED_*`、`world::action_rooted_in`、`Body.rooted` 與相關測試、固定資料的 rooted 案例都已移除；下面關於免推的規則與測試名稱僅為歷史紀錄。合力敲鐘的分組（`Room::bell_open`）不受影響。

**規則與數值**：
- 最小距離 `MIN_DIST = 0.60` 公尺，推動步長上限 `SEPARATE_PER_TICK = 0.10` 公尺。
- 移動碰撞的重疊容許值為 `TOLERANCE = 0.15` 公尺。每 tick 分離的判定容限為 1 mm。
- 延遲補償使用 `VIEW_DELAY_TICKS = 2` 的歷史位置（預設約 0.2 秒）。碰撞結果與請求位置相差超過 0.05 公尺時，向移動者送出校正。
- 位置校正的最短間隔為 `CORRECTION_GAP = 300` 毫秒。節流期間若玩家受到碰撞校正，房間會在間隔屆滿後的 tick 用 `Sync` 補送當下的伺服器位置。
- 定點免推適用於 `prostrate`（禮拜 8,000 毫秒）、`chant`（誦經 24,000 毫秒）、`incense`（上香 6,000 毫秒）、`bell`（敲鐘 3,400 毫秒）。伺服器接受的位置離開動作起點超過 0.05 公尺，或玩家切換場景時即解除免推。`bow`（合十 2,200 毫秒）期間可被推動。
  - 到位寬限：已部署的客戶端先送 `action`、下一次送出佇列才送最後的 `stop`，所以動作開始後 `ROOTED_SETTLE = 500` 毫秒內的第一個 `stop`（`moving = false`），若離起點不超過 `ROOTED_SETTLE_DISTANCE = 0.6` 公尺，就把起點重新錨定到該位置並保留免推；每次動作只能重新錨定一次，移動中的位置、逾時或更遠的 `stop` 照舊解除。
  - 授予冷卻：兩次授予免推至少間隔 `ROOTED_GRANT_GAP = 2` 秒，冷卻內的定點動作照常接受與廣播，只是不授予免推，避免連送動作把寬限串成緩慢的免推步行。
  - 場景限定：只有屬於目前場景的動作才授予免推（`world::action_rooted_in`）：`prostrate`、`chant` 只在 `hall`，`bell` 只在 `courtyard`，`incense` 兩邊皆可；不符時動作仍照常接受與廣播。
  - 合力敲鐘：房間記住「目前這一聲」的開啟時刻（`Room::bell_open`）。庭院裡被接受的 `bell` 與它相差不超過 `world::BELL_JOIN_MS = 700` 毫秒是加入（開啟時刻不變），定點結束時刻對齊開啟者（開啟時刻 + 3,400 毫秒），與前端 `bellRingSlot` 的分組與 `retimeAction` 一致；否則另開一聲（`world::bell_ring_start`）。不論是否授予免推（冷卻中、騎車中）都參與分組，因為前端只看動作事件；殿內送出的 `bell` 不參與。`action` 幀的 `startedAt` 仍是每個人自己的開始時刻。
  - 本人的位置被接受且不需校正時，清除待送的碰撞校正（`correction_pending`），避免稍後過時的 `Sync` 把行走中的玩家拉回。
- 殿門範圍往庭院延伸 0.35 公尺，前後端的庭院入口矩形邊界都是 `-4.65`。伺服器驗證出入口的 `PORTAL_TOLERANCE = 0.5` 公尺。

| 驗收項目 | 測試／驗證 |
| --- | --- |
| 碰撞純函式：對頭碰撞平分、rooted 不動、牆體阻擋停下、容差內不推、重合點確定性推離、每 tick 最大位移限制、rooted 雙方不推 | `src/collide.rs` 單元測試；`collide-script.json` 共用測試向量 |
| 位置驗證與延遲補償：推動站立玩家、推動者收到 sync 且出現在 moves、定點動作不可推動、鞠躬可被推動、不穿牆推動、200ms 前離開的位置不糾正、撞飛與騎乘不參與碰撞、糾正節流限制 | `src/room/tests.rs`（`walking_into_a_standing_player_pushes_them_and_slows_the_walker`、`pushed_player_receives_a_sync_and_appears_in_moves`、`player_in_a_station_action_cannot_be_pushed`、`bowing_player_can_be_pushed`、`player_is_not_pushed_through_an_obstacle`、`moving_into_a_spot_the_other_player_left_200ms_ago_is_not_corrected`、`riders_knocked_and_grace_players_do_not_collide`、`two_players_pressing_against_each_other_get_at_most_one_sync_per_correction_gap`） |
| 每 tick 分離與殿門範圍：同點出生自動漂移分開、殿門前人群不阻礙進殿切換、玩家可推擠穿過閒置人群線、分離絕不移動 rooted 玩家 | `src/room/tests.rs`（`players_spawned_on_the_same_point_drift_apart`、`a_crowd_standing_in_front_of_the_hall_door_does_not_stop_entry`、`a_player_can_push_through_a_line_of_idle_players`、`separation_never_moves_a_rooted_player`） |
| 審查回歸：移動者與被推者在推擠停止後各收到一筆最新位置校正。連續小步離開定點或換場景會解除免推 | `src/room/tests.rs`（`collision_corrections_coalesce_and_flush_after_the_last_push`、`moving_away_from_a_station_action_or_changing_zones_clears_rooting`、`late_stop_after_a_station_action_re_anchors_once`、`settle_grace_expires_and_does_not_apply_to_moving_positions`、`station_actions_only_grant_rooting_after_the_grant_gap`、`rooting_is_only_granted_for_actions_of_the_current_zone`、`bell_joiner_within_the_window_is_rooted_until_the_opener_ends`、`bell_outside_the_window_opens_its_own_ring`、`later_joiners_align_to_the_opener_not_to_earlier_joiners`、`bell_sent_from_the_hall_does_not_touch_the_courtyard_ring`、`ungranted_bell_still_opens_a_ring`、`pushed_player_whose_own_position_is_accepted_gets_no_stale_sync`） |

未做到／限制：
- 前端已同步殿門範圍。前端硬碰撞與 mock 伺服器整合屬於 Task 4～6。
- 定點免推只檢查場景、不檢查站位距離——改過的客戶端仍可站在原地反覆送定點動作而維持免推（需要把蒲團、香爐、鐘亭站位抄到 `world.rs` 才能檢查，留待後續）。

### 玩家功德 `merit` 與雷擊動作 `struck`（2026-12-04，向下相容，不升版號）

功德是整數 `0..=MERIT_MAX`（999,999，`protocol::MERIT_MAX`；前端 `world/merit.ts` 同名），**目前是客戶端權威**：值存在玩家本機 localStorage，伺服器只驗證範圍、保存與轉送，可被本機竄改（已知、可接受）。T10 持久化時改為伺服器權威，前端只換資料來源。

- **`hello`** 新增可選欄位 `merit`：缺少或無效一律當 0，不拒絕連線。`PlayerSnapshot.merit` 在 `join` 帶出（0 時省略）；**`welcome` 的快照不帶功德**，因為整房快照要放進單則 16 KB 上限；改由 `welcome` 之後對每位功德 > 0 的玩家（含自己）逐人補送一則 `{ t:'merit', id, merit }`（0 是預設值，不送；mock 同規則）。
- **上行** `{ t:'merit', merit: n }`（不需 reqId／ack）。無效值丟棄。每條連線有獨立的功德額度，可連發 3 則，每 2 秒補 1 則，仍受連線總額度限制（`rate_limit.rs`）。值有變動時，廣播 `{ t:'merit', id, merit }` 給同房所有在線玩家（含本人、不分場景）。前端對自己 id 的回音一律忽略。
- **恢復連線**：功德留在玩家狀態裡；恢復時 `hello` 帶了有效且不同的值以它為準並補廣播。
- **動作 `struck`**：加在 `ACTIONS` 尾端（現在共 17 個；前端 `ACTION_CODES` 同步，產生腳本 `protocol-v6-vectors.py` 與 `protocol-v6.json` 的 `binary.action.codes` 一起改）。伺服器不做額外檢查，照一般動作路徑去重、限速、轉送給同場景的人與寫入快照。「功德為 0 且在暴雨中」的判定只在被劈者自己的客戶端。
- 固定資料 `protocol-v6.json` 加有效與無效的 `merit` 訊息，前後端測試都讀。

## T9 部署與正式環境壓測（P1）

Dokploy 上部署伺服器映像與前端靜態檔；前端建置設定 `VITE_WS_URL`；WebSocket 經反向代理的逾時與升級設定；日誌輪替；以外部機器對正式環境重跑 T7 情境；確認 1 vCPU／2 GiB 在 Dokploy、代理與（未來）PostgreSQL 同時運作時的餘裕。

### T9 狀態（2026-11-16）

- **已準備**（細節與步驟見 [DEPLOY.md](DEPLOY.md)）：`web/Dockerfile`＋`web/deploy/nginx.conf`（SPA 回退、MIME、快取、gzip）、`deploy/docker-compose.yml`＋`deploy/.env.example`（Dokploy Domains 分頁設網域，不手寫 Traefik 標籤；healthcheck、記憶體上限、日誌輪替、`stop_grace_period: 5s`）、伺服器 `--healthcheck` 子命令（distroless 沒有 curl）、CI 的 web 映像建置檢查。兩個映像已在本機 Docker 建置並實測回應標頭與健康檢查。
- **尚未做**：主機、網域與 Dokploy 皆未提供，沒有實際部署；Traefik 路由／TLS／wss、`/metrics` 不外洩、正式環境壓測與 1 vCPU／2 GiB 餘裕判斷都未執行。`loadtest` 不支援 `wss://`（壓測改走暫時的 HTTP 測試網域，TLS 成本未計）。

## 玩家稱號 `title`

房間在記憶體內保存十條稱號線的次數，以 `shared/titles.json` 的順序與門檻判級。每筆成功動作只記一次。誦經需完成 24 秒，足球依首次有效進球決定慣用腳，烏龍球略過。車輛撞飛分別為駕駛與行人記次，閃身只計本來會撞上的車，同一次閃身對同一台車最多一次。訪客與登入玩家都可在保留期內以 `resumeToken` 接回記錄。

- 上行 `{t:'title', track}` 與衣裝共用限速（功德另有獨立額度）。玩家可選已解鎖線的最高級，或以 `null` 隱藏；有效選擇會記為手動。
- 下行 `{t:'title', id, track, tier}` 送給同房所有在線玩家，隱藏時送 `track: null` 並省略 `tier`。自動模式掛剛升級的線，手動模式只更新目前所掛線的等級。
- `{t:'titles', unlocked}` 僅送本人，加入、恢復及升級時提供完整清單。`welcome` 後逐人補送所掛稱號，`join` 的玩家快照直接帶稱號。首次清單只還原畫面。
- 在 `web/` 執行 `MOCK_TITLES=fast npm run mock -- 5`，所有線門檻暫用 1／2／3。正式門檻與測試邊界共用 JSON。

## T10 持久化（P2）

第二期在 PostgreSQL 以登入身分 `provider:sub` 保存各線累計次數、首次進球決定的 `foot`、目前所掛稱號線（可空）及是否已手動選擇。訪客沿用記憶體保留期。同一期將功德裁定移至伺服器。

等玩法定案：決定要保存的資料（例如帳號、累計次數）後再設計資料表、連線池大小與寫入批次策略。**註記（2026-12-04）：功德目前是客戶端權威**（本機 localStorage、可被竄改，見「玩家功德 `merit` 與雷擊動作 `struck`」）；T10 要把功德改為伺服器保存與裁定（`world/merit.ts` 的 `MERIT_RULES` 搬到伺服器，雷擊判定亦可改由伺服器發動），前端只換 `MeritLedger` 的資料來源。在此之前不建立 PostgreSQL 依賴。

## 稽核修正：連線上限與防濫用（2026-12-24）

不改協定。

- **連線上限**：`MAX_CONNECTIONS`（600，超過回 503）、`MAX_CONNECTIONS_PER_IP`（50，超過回 429，來源取自 `CLIENT_IP_HEADER`，沒設定登入也有效）；房間數上限 `2 × ceil(MAX_CONNECTIONS / ROOM_CAPACITY)`，超過以 1013 關閉。見 [DEPLOY.md](DEPLOY.md)「連線上限」。
- **聊天額度**：除了每條連線的限速（超量丟棄、持續超量斷線），玩家身上另有同規則的額度（突發 3、每 2 秒 1 則），斷線恢復不會重置。
- **稱號計數**：敲鐘（只限庭院）、熊抖毛、被雷劈距離上次計入不到 5.4／1.8／27 秒（前端冷卻扣一成）就不計；動作照常接受與廣播。
- **移動**：斷線恢復的額度取「原有值」與起始值的較小者；被節流的拒絕校正由之後的 tick 補送。
- **車輛物理**：檔口碰撞體只建一次（`zone.solids` 已含）。
- **羽球拍**：持拍者改成觀戰（`team` 0），下一步從持拍名單移除並回報 `hold` 0；龍虎互換保留球拍。
- **快照精度**：`welcome`／`join` 的 `heading` 取到 0.01、`action.startedAt` 取整數毫秒；滿房最壞情況的 `welcome` 為 16,058 bytes（上限 16,384）。
