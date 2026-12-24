use crate::metrics::Metrics;
use crate::{
    protocol::{
        AuthKind, BroomOp, MAX_MOVES_PER_MESSAGE, MAX_SHORT_ID, MoveTuple, Moving, PlayerAction,
        PlayerSnapshot, ServerMessage,
    },
    vehicles::{
        params::{params, session_open},
        world::VehicleWorld,
    },
    world::{self, PORTAL_TOLERANCE, Zone},
};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

mod arena;
mod titles;
mod vehicles;
use tokio::{
    sync::{
        mpsc::{self, error::TrySendError},
        oneshot,
    },
    time::{Instant, MissedTickBehavior, interval},
};
use vehicles::Car;

/// 單一房間人數上限的上限。welcome 以單則訊息帶整房快照，必須放得進
/// MAX_MESSAGE_BYTES（見 `full_room_welcome_fits_message_limit`）。
/// ponytail: 要開放更多人須先改成分段快照，並同步調整前端 decode() 與寫入緩衝上限。
pub const MAX_ROOM_CAPACITY: usize = 50;
// sync 以單則訊息帶整個場景的其他玩家，所以房間上限不能超過單則筆數上限。
const _: () = assert!(MAX_ROOM_CAPACITY <= MAX_MOVES_PER_MESSAGE);
// 短編號在二進位幀中只有 7 位元（0～127）。
const _: () = assert!(MAX_ROOM_CAPACITY <= MAX_SHORT_ID as usize + 1);
const ROOM_IDLE: Duration = Duration::from_secs(60);
/// 位置驗證：每位玩家有一份「移動額度」（公尺），以 MOVE_SPEED × 1.5 的速度累積、移動時依距離扣除。
/// 網路卡頓後訊息一次湧到時，卡頓期間累積的額度足以涵蓋實際走過的路；額度有上限，所以不能存起來瞬移。
const SPEED_MARGIN: f64 = 1.5;
/// 額度上限：2 秒份（9.6 公尺），相當於正常速度走 3 秒。卡頓超過這個長度的玩家會被拉回伺服器上的位置。
const BUDGET_CAP: f64 = world::MOVE_SPEED * SPEED_MARGIN * 2.0;
/// 加入、切換場景、恢復連線後的起始額度（公尺）。
const BUDGET_START: f64 = 1.0;
/// 回傳位置校正給本人的最短間隔。
const CORRECTION_GAP: Duration = Duration::from_millis(300);
const MOVER_CORRECTION_DISTANCE: f64 = 0.05;
/// 每位玩家快取的 reqId 結果筆數。
const ACK_CACHE: usize = 64;
/// 改名額度（每位玩家，`rename` 與帶新名字的斷線恢復共用）：可連續改 2 次，之後平均每 2 秒 1 次。
/// 放在玩家身上而不是連線上：斷線恢復每次都換新連線，若以連線計算，反覆恢復就能無限改名洗全房的名牌。
const RENAME_BURST: f64 = 2.0;
const RENAME_PER_SEC: f64 = 0.5;

/// 廟會時段用的時鐘。
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SessionClock {
    /// 正式：以伺服器的 Unix 毫秒（`now_ms()`）判斷時段。
    Wall,
    /// 測試：`base_ms` 加上房間建立後經過的毫秒（tokio `Instant`，暫停時間的測試可以推進）。
    Fixed { base_ms: f64 },
    /// 永遠開放（負載工具；環境變數 `VEHICLE_SESSION=always`）。
    AlwaysOpen,
}

#[derive(Clone, Copy, Debug)]
pub struct RoomConfig {
    pub capacity: usize,
    /// 廣播 tick 間隔（`TICK_HZ`）。
    pub tick: Duration,
    /// 斷線後保留玩家的時間（`RESUME_GRACE_SECONDS`）。
    pub resume_grace: Duration,
    /// 每條連線的發送佇列上限。
    pub outbound_capacity: usize,
    /// 移動中的玩家超過這段時間沒有新的位置訊息，視為停止（伺服器端停止看門狗）。
    pub stale_move: Duration,
    /// 廟會時段的時鐘（預設 `Wall`）。
    pub session_clock: SessionClock,
}
impl RoomConfig {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            tick: Duration::from_millis(100),
            resume_grace: Duration::from_secs(30),
            outbound_capacity: 128,
            stale_move: Duration::from_secs(1),
            session_clock: SessionClock::Wall,
        }
    }
}

pub type Outbound = mpsc::Receiver<ServerMessage>;

/// 一條連線在房內的身分。`conn` 區分同一玩家的新舊連線，舊連線的指令一律忽略。
#[derive(Clone, Debug)]
pub(crate) struct Who {
    pub(crate) id: String,
    pub(crate) conn: u64,
}
type Reply = oneshot::Sender<Option<Who>>;
enum RoomCommand {
    Join {
        name: String,
        auth: AuthKind,
        outfit: u8,
        merit: u32,
        outbound: mpsc::Sender<ServerMessage>,
        reply: Reply,
    },
    /// `name` 與 `auth` 是這次 `hello` 的值：名字不同時採用新名字並廣播 `name`，`auth` 重新驗證過。
    Resume {
        token: String,
        name: String,
        auth: AuthKind,
        /// `hello` 帶的有效衣裝；沒有或無效為 `None`（沿用保存的衣裝）。
        outfit: Option<u8>,
        /// `hello` 帶的有效功德值；沒有或無效為 `None`（沿用保存的值）。
        merit: Option<u32>,
        outbound: mpsc::Sender<ServerMessage>,
        reply: Reply,
    },
    Disconnect(Who),
    Position {
        who: Who,
        x: f64,
        z: f64,
        heading: f64,
        moving: bool,
        at: Instant,
    },
    Action {
        who: Who,
        req_id: String,
        action: String,
        direction: Option<f64>,
    },
    Zone {
        who: Who,
        zone: String,
    },
    Broom {
        who: Who,
        op: BroomOp,
    },
    /// 改名；`name` 已經過 [`crate::protocol::clean_name`]。
    Rename {
        who: Who,
        name: String,
    },
    Chat {
        who: Who,
        text: String,
    },
    Outfit {
        who: Who,
        outfit: u8,
    },
    Title {
        who: Who,
        track: Option<usize>,
    },
    Merit {
        who: Who,
        merit: u32,
    },
    Fair {
        who: Who,
        open: bool,
    },
    Arena {
        who: Who,
        layout: u8,
    },
    Team {
        who: Who,
        team: u8,
    },
    Match {
        who: Who,
        on: bool,
    },
    /// kind 為 None 時由房間抽車種（正式路徑）；測試可指定。
    Claim {
        who: Who,
        kind: Option<u8>,
    },
    Ride {
        who: Who,
        car: Option<u8>,
    },
    Drive {
        who: Who,
        seq: u16,
        dir: u8,
        mag: u8,
    },
}

struct Link {
    conn: u64,
    tx: mpsc::Sender<ServerMessage>,
}
pub(crate) struct Player {
    id: String,
    n: u8,
    name: String,
    /// 這條連線 `hello.session` 的驗證結果（只用來回 `welcome.auth`）。
    auth: AuthKind,
    /// 衣裝編號（0..OUTFIT_COUNT），斷線保留期間與恢復連線時都保留。
    outfit: u8,
    /// 功德值（0..=MERIT_MAX），由客戶端本機帳本回報；斷線保留期間與恢復連線時都保留。
    merit: u32,
    broom: bool,
    team: u8,
    hold: u8,
    jumped_at: Option<Instant>,
    counts: [u32; crate::titles::TRACK_COUNT],
    foot: Option<usize>,
    title: Option<usize>,
    title_manual: bool,
    chant_at: Option<Instant>,
    dodged: Vec<u8>,
    flash_at: Option<Instant>,
    kick_at: Option<Instant>,
    sport_bucket: crate::rate_limit::Bucket,
    /// 聊天額度：放在玩家身上，理由同 `rename_tokens`（斷線恢復不能重置）。
    chat_bucket: crate::rate_limit::Bucket,
    /// 有冷卻的動作最近一次「計入稱號」的時間，索引同稱號線。
    counted_at: [Option<Instant>; crate::titles::TRACK_COUNT],
    // 上一筆接受的位置與推得的速度；碰撞修正不覆蓋這筆樣本。
    sport_position: Option<(f64, f64)>,
    velocity: (f64, f64),
    token: String,
    zone: &'static Zone,
    x: f64,
    z: f64,
    heading: f64,
    moving: bool,
    action: Option<PlayerAction>,
    /// `None` 表示斷線保留中。
    link: Option<Link>,
    grace_until: Option<Instant>,
    /// 最後一次接受位置的時間，速度驗證以它為基準。
    last_at: Instant,
    /// 最後一則被接受的位置訊息時間，停止看門狗以它為基準。
    last_pos_msg: Instant,
    /// 移動額度（公尺），算到 `last_at` 為止。
    budget: f64,
    /// 最近一次把位置校正回傳給本人的時間。
    corrected_at: Option<Instant>,
    /// 因玩家碰撞而待送給本人的座標校正。
    correction_pending: bool,
    /// 下個 tick 要廣播這位玩家的位置。
    dirty: bool,
    /// 這位收件人的 moves 曾被丟棄，下個放得進佇列的 tick 改送 sync。
    needs_sync: bool,
    acks: VecDeque<(String, ServerMessage)>,
    /// 改名額度（次數），算到 `rename_at` 為止。
    rename_tokens: f64,
    rename_at: Instant,
    pub(crate) riding: Option<u8>,
    pub(crate) claim_at: Option<Instant>,
    pub(crate) last_drive_seq: u16,
    pub(crate) last_active_drive: Instant,
    pub(crate) drive_seq_init: bool,
    pub(crate) needs_cars_sync: bool,
    pub(crate) knocked_until: Option<Instant>,
    pub(crate) immune_until: Option<Instant>,
    pub(crate) trail: [(f64, f64); 4],
    pub(crate) trail_len: u8,
}

impl Player {
    fn dodging(&self, now: Instant) -> bool {
        self.flash_at
            .is_some_and(|at| now - at < Duration::from_millis(600))
    }

    fn connected_as(&self, who: &Who) -> bool {
        self.link.as_ref().is_some_and(|link| link.conn == who.conn)
    }
    fn take_correction(&mut self, now: Instant) -> Option<MoveTuple> {
        if self
            .corrected_at
            .is_some_and(|at| now.saturating_duration_since(at) < CORRECTION_GAP)
        {
            return None;
        }
        self.corrected_at = Some(now);
        self.correction_pending = false;
        Some(tuple(self))
    }

    /// 有額度就扣一次並回 true。
    fn take_rename(&mut self, now: Instant) -> bool {
        let elapsed = now.saturating_duration_since(self.rename_at).as_secs_f64();
        self.rename_tokens = (self.rename_tokens + elapsed * RENAME_PER_SEC).min(RENAME_BURST);
        self.rename_at = now;
        if self.rename_tokens < 1.0 {
            return false;
        }
        self.rename_tokens -= 1.0;
        true
    }

    pub(crate) fn push_trail(&mut self) {
        self.trail[3] = self.trail[2];
        self.trail[2] = self.trail[1];
        self.trail[1] = self.trail[0];
        self.trail[0] = (self.x, self.z);
        if self.trail_len < 4 {
            self.trail_len += 1;
        }
    }

    pub(crate) fn trail_pos(&self, delay_ticks: usize) -> (f64, f64) {
        if delay_ticks == 0 || self.trail_len == 0 {
            return (self.x, self.z);
        }
        let max_idx = (self.trail_len as usize).saturating_sub(1);
        let idx = (delay_ticks - 1).min(max_idx);
        self.trail[idx]
    }
}

struct Admission {
    name: String,
    auth: AuthKind,
    outfit: Option<u8>,
    merit: Option<u32>,
    resume_token: Option<String>,
    reply: oneshot::Sender<Membership>,
}
#[derive(Clone)]
pub struct Lobby {
    tx: mpsc::Sender<Admission>,
}
pub struct Membership {
    who: Who,
    room: mpsc::Sender<RoomCommand>,
    pub outbound: Outbound,
}
impl Membership {
    /// 位置是可取代的狀態：房間指令佇列滿時直接丟棄，不讓連線 task 等待。
    pub fn position(&self, x: f64, z: f64, heading: f64, moving: bool, at: Instant) {
        let _ = self.room.try_send(RoomCommand::Position {
            who: self.who.clone(),
            x,
            z,
            heading,
            moving,
            at,
        });
    }
    pub async fn action(&self, req_id: String, action: String, direction: Option<f64>) {
        let _ = self
            .room
            .send(RoomCommand::Action {
                who: self.who.clone(),
                req_id,
                action,
                direction,
            })
            .await;
    }
    pub async fn broom(&self, op: BroomOp) {
        let _ = self
            .room
            .send(RoomCommand::Broom {
                who: self.who.clone(),
                op,
            })
            .await;
    }

    /// 改名（已清理）。與 action 一樣不可丟棄，以 `send` 等房間佇列有空位。
    pub async fn rename(&self, name: String) {
        let _ = self
            .room
            .send(RoomCommand::Rename {
                who: self.who.clone(),
                name,
            })
            .await;
    }
    /// 聊天可丟棄：房間指令佇列滿時直接丟棄。
    pub fn chat(&self, text: String) {
        let _ = self.room.try_send(RoomCommand::Chat {
            who: self.who.clone(),
            text,
        });
    }
    /// 更換衣裝（值已驗證）。是狀態而不是可丟棄的資料，所以等房間指令佇列有空位。
    pub async fn outfit(&self, outfit: u8) {
        let _ = self
            .room
            .send(RoomCommand::Outfit {
                who: self.who.clone(),
                outfit,
            })
            .await;
    }
    /// 更新功德值（值已驗證）。同衣裝，是狀態所以等房間指令佇列有空位。
    pub async fn merit(&self, merit: u32) {
        let _ = self
            .room
            .send(RoomCommand::Merit {
                who: self.who.clone(),
                merit,
            })
            .await;
    }
    /// 切換演武場佈置（只有在演武場的玩家有效，房間判斷）。
    pub async fn arena(&self, layout: u8) {
        let _ = self
            .room
            .send(RoomCommand::Arena {
                who: self.who.clone(),
                layout,
            })
            .await;
    }
    pub async fn team(&self, team: u8) {
        let _ = self
            .room
            .send(RoomCommand::Team {
                who: self.who.clone(),
                team,
            })
            .await;
    }
    pub async fn set_match(&self, on: bool) {
        let _ = self
            .room
            .send(RoomCommand::Match {
                who: self.who.clone(),
                on,
            })
            .await;
    }
    /// 手動開關廟會時段。
    pub async fn fair(&self, open: bool) {
        let _ = self
            .room
            .send(RoomCommand::Fair {
                who: self.who.clone(),
                open,
            })
            .await;
    }
    pub async fn claim(&self) {
        let _ = self
            .room
            .send(RoomCommand::Claim {
                who: self.who.clone(),
                kind: None,
            })
            .await;
    }
    pub async fn ride(&self, car: Option<u8>) {
        let _ = self
            .room
            .send(RoomCommand::Ride {
                who: self.who.clone(),
                car,
            })
            .await;
    }
    /// 駕駛輸入是高頻可取代狀態，使用 try_send 避免阻塞。
    pub fn drive(&self, seq: u16, dir: u8, mag: u8) {
        let _ = self.room.try_send(RoomCommand::Drive {
            who: self.who.clone(),
            seq,
            dir,
            mag,
        });
    }
    pub async fn zone(&self, zone: String) {
        let _ = self
            .room
            .send(RoomCommand::Zone {
                who: self.who.clone(),
                zone,
            })
            .await;
    }
    /// 連線結束：玩家進入斷線保留期（保留期滿才廣播 leave）。
    pub async fn disconnect(self) {
        let _ = self.room.send(RoomCommand::Disconnect(self.who)).await;
    }
}
impl Lobby {
    pub fn new(config: RoomConfig, max_rooms: usize, metrics: Arc<Metrics>) -> Self {
        assert!((1..=MAX_ROOM_CAPACITY).contains(&config.capacity));
        let (tx, mut rx) = mpsc::channel::<Admission>(128);
        tokio::spawn(async move {
            let mut rooms: BTreeMap<u64, mpsc::Sender<RoomCommand>> = BTreeMap::new();
            let mut next_room = 0u64;
            let mut cleanup = interval(Duration::from_millis(100));
            loop {
                tokio::select! {
                    request = rx.recv() => {
                        let Some(request) = request else { break };
                        if request.reply.is_closed() { continue; }
                        rooms.retain(|_, room| !room.is_closed());
                        let (outbound, receiver) = mpsc::channel(config.outbound_capacity);
                        let mut assigned = None;
                        // resumeToken 以「房間編號.隨機值」編碼，直接找到原房間。
                        if let Some(token) = &request.resume_token
                            && let Some(room) = token
                                .split_once('.')
                                .and_then(|(no, _)| u64::from_str_radix(no, 16).ok())
                                .and_then(|no| rooms.get(&no))
                        {
                            let (reply, received) = oneshot::channel();
                            let command = RoomCommand::Resume { token: token.clone(), name: request.name.clone(), auth: request.auth, outfit: request.outfit, merit: request.merit, outbound: outbound.clone(), reply };
                            if room.send(command).await.is_ok() && let Ok(Some(who)) = received.await {
                                assigned = Some((who, room.clone()));
                            }
                        }
                        if assigned.is_none() {
                            for room in rooms.values() {
                                if let Some(who) = join(room, &request.name, request.auth, request.outfit.unwrap_or(0), request.merit.unwrap_or(0), outbound.clone()).await {
                                    assigned = Some((who, room.clone())); break;
                                }
                            }
                        }
                        // 房間數到上限就不開新房：回 None，連線以 1013 關閉。
                        if assigned.is_none() && rooms.len() < max_rooms {
                            next_room += 1;
                            let (tx, rx) = mpsc::channel(128);
                            tokio::spawn(run_room(next_room, config, rx, metrics.clone()));
                            if let Some(who) = join(&tx, &request.name, request.auth, request.outfit.unwrap_or(0), request.merit.unwrap_or(0), outbound.clone()).await { assigned = Some((who, tx.clone())); }
                            rooms.insert(next_room, tx);
                        }
                        if let Some((who, room)) = assigned {
                            // If the connection disappeared, dropping the receiver lets the room reclaim it.
                            let _ = request.reply.send(Membership { who, room, outbound: receiver });
                        }
                    }
                    _ = cleanup.tick() => rooms.retain(|_, room| !room.is_closed()),
                }
            }
        });
        Self { tx }
    }
    /// 加入房間；帶有效的 `resume_token` 時恢復原本的玩家，否則視為新玩家。
    /// `name` 已清理；`auth` 是這次 `hello.session` 的驗證結果。
    /// `outfit` 是 `hello` 帶的有效衣裝（缺少或無效為 `None`）：新玩家以它為準（沒有則 0），
    /// 恢復時只有與保存值不同才更換。
    pub async fn join(
        &self,
        name: String,
        auth: AuthKind,
        resume_token: Option<String>,
        outfit: Option<u8>,
        merit: Option<u32>,
    ) -> Option<Membership> {
        let (reply, received) = oneshot::channel();
        self.tx
            .send(Admission {
                name,
                auth,
                outfit,
                merit,
                resume_token,
                reply,
            })
            .await
            .ok()?;
        received.await.ok()
    }
}
async fn join(
    room: &mpsc::Sender<RoomCommand>,
    name: &str,
    auth: AuthKind,
    outfit: u8,
    merit: u32,
    outbound: mpsc::Sender<ServerMessage>,
) -> Option<Who> {
    let (reply, received) = oneshot::channel();
    room.send(RoomCommand::Join {
        name: name.into(),
        auth,
        outfit,
        merit,
        outbound,
        reply,
    })
    .await
    .ok()?;
    received.await.ok().flatten()
}

pub(crate) fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as f64
}
/// 四捨五入到 0.01；`+ 0.0` 把 -0.0 轉成 0.0。
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0 + 0.0
}
pub(crate) fn tuple(p: &Player) -> MoveTuple {
    let moving = if p.moving {
        Moving::Moving
    } else {
        Moving::Stopped
    };
    (p.n, round2(p.x), round2(p.z), round2(p.heading), moving)
}

/// 本 tick 每位玩家的狀態；收件人依場景與是否變動從中篩選。
struct TickState {
    n: u8,
    zone: &'static str,
    tuple: MoveTuple,
    dirty: bool,
}

/// 房間 actor 擁有全部玩家狀態；只在自己的 task 內修改，對連線只用 `try_send`，不會被任何連線拖住。
pub struct Room {
    pub(crate) id: String,
    pub(crate) no: u64,
    pub(crate) config: RoomConfig,
    pub(crate) metrics: Arc<Metrics>,
    pub(crate) players: HashMap<String, Player>,
    pub(crate) next_conn: u64,
    pub(crate) vehicles: VehicleWorld,
    pub(crate) cars: BTreeMap<u8, Car>,
    pub(crate) physics_steps: u64,
    /// 房間建立的時刻（`SessionClock::Fixed` 以它為起點）。
    pub(crate) created: Instant,
    /// 上一個 tick 的時段是否開放；偵測「開放 → 關閉」用。
    pub(crate) session_was_open: bool,
    /// 玩家手動開關的廟會狀態（`fair` 訊息，暫時的功能）；`Some` 時不看時鐘。
    pub(crate) fair_override: Option<bool>,
    /// 演武場目前的佈置（`arena` 訊息）；沒人時也保留，房間結束歸零。
    pub(crate) arena_layout: u8,
    game: crate::sports::Match,
    /// 目前這一聲鐘的開啟時刻（庭院裡最近一個另開一聲的 bell 動作被接受的時刻）；
    /// 加入者的定點結束時刻對齊它（`world::bell_ring_start`）。鐘只有一口，每房一個值。
    pub(crate) bell_open: Option<Instant>,
}

impl Room {
    pub fn new(no: u64, config: RoomConfig, metrics: Arc<Metrics>) -> Self {
        Self {
            id: format!("room-{no}"),
            no,
            config,
            metrics,
            players: HashMap::new(),
            next_conn: 0,
            vehicles: VehicleWorld::new(&world::COURTYARD),
            cars: BTreeMap::new(),
            physics_steps: 0,
            created: Instant::now(),
            session_was_open: true,
            fair_override: None,
            arena_layout: 0,
            game: Default::default(),
            bell_open: None,
        }
    }
    /// 廟會時段與車輛 `fadeAt` 用的伺服器毫秒：`Wall`／`AlwaysOpen` 為 `now_ms()`，
    /// `Fixed` 為 `base_ms` 加上房間建立至 `now` 的毫秒。
    pub(crate) fn session_ms(&self, now: Instant) -> f64 {
        match self.config.session_clock {
            SessionClock::Fixed { base_ms } => {
                base_ms + now.saturating_duration_since(self.created).as_secs_f64() * 1000.0
            }
            SessionClock::Wall | SessionClock::AlwaysOpen => now_ms(),
        }
    }
    /// 目前是否在廟會時段內（可以領車、上車）。
    pub(crate) fn session_is_open(&self, now: Instant) -> bool {
        self.fair_override.unwrap_or_else(|| {
            self.config.session_clock == SessionClock::AlwaysOpen
                || session_open(self.session_ms(now), &params().session)
        })
    }
    fn new_token(&self) -> String {
        format!("{:x}.{:032x}", self.no, rand::random::<u128>())
    }
    /// 最小的未使用編號（含斷線保留中的玩家）；離開的玩家編號因此會被之後加入的人回收。
    fn free_number(&self) -> Option<u8> {
        (0..=MAX_SHORT_ID).find(|n| self.players.values().all(|p| p.n != *n))
    }
    fn snapshot(p: &Player) -> PlayerSnapshot {
        PlayerSnapshot {
            zone: Some(p.zone.id.into()),
            id: p.id.clone(),
            n: p.n,
            name: p.name.clone(),
            x: round2(p.x),
            z: round2(p.z),
            heading: round2(p.heading),
            action: p.action.clone(),
            outfit: p.outfit,
            merit: p.merit,
            title: p.display_title(),
            broom: p.broom,
            team: p.team,
            hold: p.hold,
        }
    }
    fn welcome(&self, p: &Player) -> ServerMessage {
        ServerMessage::Welcome {
            self_id: p.id.clone(),
            room: self.id.clone(),
            resume_token: p.token.clone(),
            server_time: now_ms(),
            auth: p.auth,
            // welcome 不帶功德（整房快照要放進 16 KB）；改由 `send_welcome` 之後逐人補送 `merit`。
            players: self
                .players
                .values()
                .map(|q| PlayerSnapshot {
                    merit: 0,
                    title: None,
                    ..Self::snapshot(q)
                })
                .collect(),
            cars: self.car_snapshots(),
        }
    }
    /// 連線指令只在 conn 相符（目前這條連線）時生效。
    fn live(&mut self, who: &Who) -> Option<&mut Player> {
        self.players
            .get_mut(&who.id)
            .filter(|p| p.connected_as(who))
    }

    /// 在線、未騎乘、未被撞飛、非斷線保留期。
    pub(crate) fn collides(p: &Player, now: Instant) -> bool {
        p.link.is_some()
            && p.grace_until.is_none()
            && p.riding.is_none()
            && p.knocked_until.is_none_or(|t| now >= t)
    }

    fn join(
        &mut self,
        name: String,
        auth: AuthKind,
        outfit: u8,
        merit: u32,
        outbound: mpsc::Sender<ServerMessage>,
        now: Instant,
    ) -> Option<Who> {
        if self.players.len() >= self.config.capacity {
            return None;
        }
        let n = self.free_number()?;
        let id = format!("p-{:032x}", rand::random::<u128>());
        self.next_conn += 1;
        let conn = self.next_conn;
        let spawn = world::COURTYARD.spawn;
        let sz = spawn.z;
        let candidates =
            std::iter::repeat_with(|| spawn.x + rand::random_range(-2.0..=2.0)).take(SPAWN_TRIES);
        let sx = least_crowded(candidates, |x| {
            self.players
                .values()
                .filter(|p| p.zone.id == world::COURTYARD.id)
                .map(|p| (p.x - x).hypot(p.z - sz))
                .fold(f64::INFINITY, f64::min)
        });
        let player = Player {
            id: id.clone(),
            n,
            name,
            auth,
            outfit,
            merit,
            broom: false,
            team: 0,
            hold: 0,
            jumped_at: None,
            counts: Default::default(),
            foot: None,
            title: None,
            title_manual: false,
            chant_at: None,
            dodged: Vec::new(),
            flash_at: None,
            kick_at: None,
            velocity: (0., 0.),
            sport_position: None,
            sport_bucket: crate::rate_limit::Bucket::sport(now),
            chat_bucket: crate::rate_limit::Bucket::chat(now),
            counted_at: Default::default(),
            token: self.new_token(),
            zone: &world::COURTYARD,
            x: sx,
            z: sz,
            heading: spawn.heading,
            moving: false,
            action: None,
            link: Some(Link { conn, tx: outbound }),
            grace_until: None,
            last_at: now,
            last_pos_msg: now,
            budget: BUDGET_START,
            corrected_at: None,
            correction_pending: false,
            dirty: false,
            needs_sync: false,
            acks: VecDeque::new(),
            rename_tokens: RENAME_BURST,
            rename_at: now,
            riding: None,
            claim_at: None,
            last_drive_seq: 0,
            last_active_drive: now,
            drive_seq_init: false,
            needs_cars_sync: true,
            knocked_until: None,
            immune_until: None,
            trail: [(sx, sz); 4],
            trail_len: 1,
        };
        self.players.insert(id.clone(), player);
        if !self.send_welcome(&id, now) {
            self.players.remove(&id);
            return None;
        }
        Some(Who { id, conn })
    }

    /// 以有效、未過期、尚未使用過的 token 恢復玩家；token 立即換新，舊連線若還在會被取代。
    /// `hello` 帶來的名字與保留的不同時採用新名字（前端改名後斷線重連，不能退回舊名字），
    /// 送出 welcome 後對全房廣播 `name`；但要扣改名額度，額度用完就保留舊名、不廣播
    /// （welcome 的快照是舊名，前端以它為準）。`auth` 改為這次驗證的結果。
    #[allow(clippy::too_many_arguments)] // hello 帶的欄位逐一傳入，與 `join` 對稱
    fn resume(
        &mut self,
        token: &str,
        name: String,
        auth: AuthKind,
        outfit: Option<u8>,
        merit: Option<u32>,
        outbound: mpsc::Sender<ServerMessage>,
        now: Instant,
    ) -> Option<Who> {
        let id = self
            .players
            .values()
            .find(|p| p.token == token && p.grace_until.is_none_or(|t| t > now))?
            .id
            .clone();
        self.settle_chant(&id, now);
        if self.players.get(&id).is_some_and(|p| p.riding.is_some()) {
            self.dismount(&id, now);
        }
        self.game.remove_player(&id);
        self.clear_sport_equipment_and_team(&id, now);
        self.next_conn += 1;
        let conn = self.next_conn;
        let token = self.new_token();
        let p = self.players.get_mut(&id)?;
        p.sport_position = None;
        p.velocity = (0., 0.);
        p.chant_at = None;
        p.token = token;
        p.auth = auth;
        let renamed = p.name != name && p.take_rename(now);
        if !renamed && p.name != name {
            self.metrics.rate_limited();
        }
        if renamed {
            p.name = name.clone();
        }
        // 取代舊連線：舊的 Sender 被丟棄，舊連線的 session 送完佇列後以 1013 關閉。
        p.link = Some(Link { conn, tx: outbound });
        p.grace_until = None;
        p.needs_sync = false;
        p.needs_cars_sync = true;
        p.correction_pending = false;
        p.last_at = now;
        // 只能變少：恢復連線不能拿來補滿額度。
        p.budget = p.budget.min(BUDGET_START);
        p.trail = [(p.x, p.z); 4];
        p.trail_len = 1;
        if p.moving {
            p.moving = false;
            p.dirty = true;
        }
        // hello 帶了有效且不同的衣裝以它為準（welcome 已含新值）；其他人要另外得知。
        let changed = outfit.filter(|o| *o != p.outfit);
        if let Some(o) = changed {
            p.outfit = o;
        }
        // 功德值同理：hello 帶了有效且不同的值以它為準，其他人要另外得知。
        let merit_changed = merit.filter(|m| *m != p.merit);
        if let Some(m) = merit_changed {
            p.merit = m;
        }
        if !self.send_welcome(&id, now) {
            self.detach(&id, now);
            return None;
        }
        if renamed {
            self.broadcast(
                ServerMessage::Name {
                    id: id.clone(),
                    name,
                },
                now,
                |_| true,
            );
        }
        if let Some(outfit) = changed {
            let message = ServerMessage::Outfit {
                id: id.clone(),
                outfit,
            };
            self.broadcast(message, now, |q| q.id != id);
        }
        if let Some(merit) = merit_changed {
            let message = ServerMessage::Merit {
                id: id.clone(),
                merit,
            };
            self.broadcast(message, now, |q| q.id != id);
        }
        Some(Who { id, conn })
    }

    fn send_welcome(&self, id: &str, now: Instant) -> bool {
        let Some(p) = self.players.get(id) else {
            return false;
        };
        let Some(link) = &p.link else { return false };
        if link.tx.try_send(self.welcome(p)).is_err() {
            return false;
        }
        // 廟會被手動開關過，或設定為永遠開放：新進與恢復的連線補上目前狀態（沒有就依時鐘，不送）。
        // 前端依本機時鐘判斷時段，不補送的話永遠開放的伺服器在每小時後半會被前端自己擋下領車與上車。
        let always = self.config.session_clock == SessionClock::AlwaysOpen;
        let fair_ok = match self.fair_override.or(always.then_some(true)) {
            Some(open) => link.tx.try_send(ServerMessage::Fair { open }).is_ok(),
            None => true,
        };
        // 功德大於 0 的玩家（含自己）逐人補送 `merit`；0 是預設值，不送。
        let merit_ok = self.players.values().filter(|q| q.merit > 0).all(|q| {
            link.tx
                .try_send(ServerMessage::Merit {
                    id: q.id.clone(),
                    merit: q.merit,
                })
                .is_ok()
        });
        // 演武場佈置不是預設值時補送；前端每次 welcome 都先重設為 0。
        fair_ok
            && merit_ok
            && (self.arena_layout == 0
                || link
                    .tx
                    .try_send(ServerMessage::Arena {
                        layout: self.arena_layout,
                    })
                    .is_ok())
            && (!self.game.on()
                || (link.tx.try_send(self.game.message()).is_ok()
                    && self
                        .game
                        .round_message(self.session_ms(now) as u64)
                        .is_none_or(|round| link.tx.try_send(round).is_ok())))
            && self
                .players
                .values()
                .filter(|q| q.title.is_some())
                .all(|q| link.tx.try_send(q.title_message()).is_ok())
            && link.tx.try_send(p.unlocked_message()).is_ok()
    }

    /// 通知同房（連線中、符合 `to`）的玩家。不可丟棄的訊息放不進佇列代表慢速接收者，
    /// 該連線被中斷（session 以 1013 關閉），玩家進入斷線保留期。
    fn broadcast(&mut self, message: ServerMessage, now: Instant, to: impl Fn(&Player) -> bool) {
        let failed: Vec<(String, bool)> = self
            .players
            .values()
            .filter(|p| to(p))
            .filter_map(|p| {
                let error = p.link.as_ref()?.tx.try_send(message.clone()).err()?;
                Some((p.id.clone(), matches!(error, TrySendError::Full(_))))
            })
            .collect();
        for (id, full) in failed {
            // 對方連線已結束（佇列關閉）不算慢速接收者，只有佇列塞滿才計入指標。
            if full {
                tracing::warn!(player = %id, "slow receiver, closing connection");
                self.metrics.slow_receiver_closed();
            }
            self.detach(&id, now);
        }
    }
    fn send_to(&mut self, id: &str, message: ServerMessage, now: Instant) {
        self.broadcast(message, now, |p| p.id == id);
    }

    /// 連線中斷：保留玩家 `resume_grace`，立即視為停止（下個 tick 廣播一次），不廣播 leave。
    fn detach(&mut self, id: &str, now: Instant) {
        self.settle_chant(id, now);
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        if p.riding.is_some() {
            self.dismount(id, now);
        }
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        self.vehicles.set_walker(p.n, None);
        p.chant_at = None;
        if p.link.take().is_some() {
            p.grace_until = Some(now + self.config.resume_grace);
            if p.moving {
                p.moving = false;
                p.dirty = true;
            }
        }
        self.clear_sport_equipment_and_team(id, now);
    }

    fn position(&mut self, who: &Who, x: f64, z: f64, heading: f64, moving: bool, at: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.riding.is_some() || p.knocked_until.is_some_and(|t| at < t) {
            return;
        }
        if !(x.is_finite() && z.is_finite() && heading.is_finite()) {
            return;
        }
        let (cx, cz) = p.zone.bounds.clamp(x, z);
        let elapsed = at.saturating_duration_since(p.last_at).as_secs_f64();
        let budget = (p.budget + world::MOVE_SPEED * SPEED_MARGIN * elapsed).min(BUDGET_CAP);
        let distance = (cx - p.x).hypot(cz - p.z);
        if distance > budget || p.zone.blocked(p.x, p.z, cx, cz) {
            // 拒絕（太遠，或直線穿過障礙物）：維持原位置，下個 tick 重送給其他人，
            // 並以只含本人的 sync 把伺服器上的位置回傳給本人，讓他的畫面回到同一個位置。
            p.dirty = true;
            p.correction_pending = true;
            if let Some(correction) = p.take_correction(at) {
                let id = p.id.clone();
                self.send_correction(&id, correction, at);
            }
            return;
        }
        // --- 碰撞解析 ---
        let zone = p.zone;
        let p_id = p.id.clone();
        let p_prev = (p.x, p.z);

        // 取同場景其他 collides 的玩家，位置用 VIEW_DELAY_TICKS 個 tick 前的紀錄，依 n 排序
        let mut others: Vec<crate::collide::Body> = self
            .players
            .values()
            .filter(|q| q.zone.id == zone.id && q.id != p_id && Self::collides(q, at))
            .map(|q| {
                let (ox, oz) = q.trail_pos(crate::collide::VIEW_DELAY_TICKS);
                crate::collide::Body {
                    n: q.n,
                    x: ox,
                    z: oz,
                }
            })
            .collect();
        others.sort_by_key(|b| b.n);

        let ((res_x, res_z), pushed) = crate::collide::resolve_move(
            (cx, cz),
            p_prev,
            &others,
            crate::collide::TOLERANCE,
            |x, z| zone.is_valid(x, z),
        );

        let heading = world::normalize_heading(heading);
        let mover_diff = (res_x - cx).hypot(res_z - cz);

        // mover 的結果與送來的位置相差超過 0.05：存結果、dirty = true，並比照既有的拒絕分支對本人送 sync
        let correct_mover = mover_diff > MOVER_CORRECTION_DISTANCE;
        let (final_x, final_z) = if correct_mover {
            (res_x, res_z)
        } else {
            (cx, cz)
        };

        let Some(p) = self.players.get_mut(&p_id) else {
            return;
        };
        if (final_x, final_z, heading, moving) != (p.x, p.z, p.heading, p.moving) {
            p.dirty = true;
        }
        p.track_velocity(final_x, final_z, moving, at);
        (p.x, p.z, p.heading, p.moving) = (final_x, final_z, heading, moving);
        let moved_dist = (final_x - p_prev.0).hypot(final_z - p_prev.1);
        p.budget = (budget - moved_dist).max(0.0);
        p.last_at = at;
        p.last_pos_msg = at;

        let mut syncs_to_send = Vec::new();

        if correct_mover {
            p.dirty = true;
            p.correction_pending = true;
            if let Some(correction) = p.take_correction(at) {
                syncs_to_send.push((p_id, correction));
            }
        } else {
            // 本人的位置被接受且不需校正：之前待送的碰撞校正已過時，不要再把他拉回去。
            p.correction_pending = false;
        }

        // 被推動的人：把推動的位移量加到目前位置上，再做一次 valid 檢查，不合法就不動；dirty = true、moving 不變，對他本人送 sync（同樣節流）
        // 推擠是對對方的歷史位置算的，同一份歷史會被兩個 tick 之間的好幾則訊息重複使用：
        // 只推到與 mover 這次的位置分開（MIN_DIST）為止，已經分開就不再推，否則會一直累加。
        for m in pushed {
            let Some(orig) = others.iter().find(|b| b.n == m.n) else {
                continue;
            };
            let dx = m.x - orig.x;
            let dz = m.z - orig.z;
            if let Some(q) = self
                .players
                .values_mut()
                .find(|q| q.n == m.n && q.zone.id == zone.id)
            {
                let need = crate::collide::MIN_DIST - (q.x - final_x).hypot(q.z - final_z);
                let len = dx.hypot(dz);
                if need <= 0.0 || len < 1e-9 {
                    continue;
                }
                let k = (need / len).min(1.0);
                let new_x = q.x + dx * k;
                let new_z = q.z + dz * k;
                if q.zone.is_valid(new_x, new_z) {
                    q.x = new_x;
                    q.z = new_z;
                    q.dirty = true;
                    q.correction_pending = true;
                    if let Some(correction) = q.take_correction(at) {
                        syncs_to_send.push((q.id.clone(), correction));
                    }
                }
            }
        }

        for (target_id, correction) in syncs_to_send {
            self.send_correction(&target_id, correction, at);
        }
    }

    fn send_correction(&mut self, id: &str, correction: MoveTuple, now: Instant) {
        self.send_to(
            id,
            ServerMessage::Sync {
                m: vec![correction],
            },
            now,
        );
    }

    fn action(
        &mut self,
        who: &Who,
        req_id: String,
        action: String,
        direction: Option<f64>,
        now: Instant,
    ) {
        self.settle_chant(&who.id, now);
        let bell_open = self.bell_open;
        let mut ring_start = None;
        let Some(p) = self
            .players
            .get_mut(&who.id)
            .filter(|p| p.connected_as(who))
        else {
            return;
        };
        let mut started = None;
        if let Some((_, ack)) = p.acks.iter().find(|(r, _)| *r == req_id) {
            let ack = ack.clone();
            self.send_to(&who.id, ack, now);
            return;
        }
        let known = world::action(&action);
        let sport = world::is_sport_action(&action);
        let flash = matches!(action.as_str(), "flash_step_left" | "flash_step_right");
        let kick = matches!(
            action.as_str(),
            "wanderer_kick_left" | "wanderer_kick_right"
        );
        let reason = match direction {
            _ if !sport && p.knocked_until.is_some_and(|t| now < t) => Some("knocked"),
            None => Some("unsupported_data"),
            _ if (flash || kick) && p.riding.is_some() => Some("riding"),
            _ if (flash || kick)
                && (p.dodging(now)
                    || p.kick_at
                        .is_some_and(|at| now - at < Duration::from_millis(850))) =>
            {
                Some("rate_limited")
            }
            _ if flash
                && p.flash_at
                    .is_some_and(|at| now - at < Duration::from_millis(800)) =>
            {
                Some("rate_limited")
            }
            Some(_) if sport && !p.sport_bucket.take(now) => {
                self.metrics.rate_limited();
                Some("rate_limited")
            }
            Some(_) if sport && (p.zone.id != world::ARENA.id || p.riding.is_some()) => {
                Some("no_match")
            }
            Some(dir) if sport => {
                let player = p.sport_view(now);
                self.game.action(&player, &action, dir).err()
            }
            _ if known.is_none() => Some("unknown_action"),
            _ => None,
        };
        let ack = ServerMessage::Ack {
            req_id: req_id.clone(),
            ok: reason.is_none(),
            reason: reason.map(Into::into),
        };
        if p.acks.len() >= ACK_CACHE {
            p.acks.pop_front();
        }
        p.acks.push_back((req_id, ack.clone()));
        if let (None, Some(id), Some(code)) = (reason, known, world::action_code(&action)) {
            p.chant_at = (id == "chant").then_some(now);
            if flash {
                p.dodged.clear();
                p.flash_at = Some(now);
            }
            if kick {
                p.kick_at = Some(now);
            }
            if id == "jump" {
                p.jumped_at = Some(now);
            }
            let started_at = now_ms();
            // 合力敲鐘：前端以 startedAt 分組，不知道定點是否授予，所以庭院裡每個被接受的 bell 都參與分組；
            // 加入者的定點結束時刻對齊這一聲的開啟者。殿內的 bell 不影響庭院這一聲。
            let base = if id == "bell" && p.zone.id == world::COURTYARD.id {
                let t0 = world::bell_ring_start(bell_open, now);
                ring_start = Some(t0);
                t0
            } else {
                now
            };
            // 快照（welcome／join）裡的 bell 存這一聲的開啟時刻：開啟者之後改做別的動作或離房時，
            // 進房的人仍能從加入者還原同一個 t0（即時廣播仍帶實際開始時間，前端自己對齊）。
            p.action = (!sport).then(|| PlayerAction {
                id: id.into(),
                started_at: (started_at
                    - now.saturating_duration_since(base).as_secs_f64() * 1000.0)
                    .round(),
            });
            let everywhere = world::action_heard_everywhere(id, p.zone.id);
            started = Some((p.n, code, started_at, p.zone.id, everywhere));
        }
        if ring_start.is_some() {
            self.bell_open = ring_start;
        }
        self.send_to(&who.id, ack, now);
        if let Some((n, code, started_at, zone, everywhere)) = started {
            let message = ServerMessage::Action {
                n,
                code,
                started_at,
            };
            // 庭院的鐘聲全寺都聽得見：送給所有場景；其他動作只送同場景。
            self.broadcast(message, now, |q| {
                (everywhere || q.zone.id == zone) && q.id != who.id
            });
            // 間隔是前端冷卻（6、2、30 秒）扣一成，容許網路抖動。
            let cooled = match action.as_str() {
                "bear_shake" => Some(("bear", 1_800)),
                "bell" if zone == world::COURTYARD.id => Some(("bell", 5_400)),
                "struck" => Some(("struck", 27_000)),
                _ => None,
            };
            if let Some((track, ms)) = cooled {
                self.count_title_spaced(&who.id, track, Duration::from_millis(ms), now);
            }
            if kick {
                self.kick_forward(&who.id, now);
            }
        }
    }

    fn kick_forward(&mut self, id: &str, now: Instant) {
        let from = &self.players[id];
        let zone = from.zone;
        let (sx, sz) = from.heading.sin_cos();
        let target = self
            .players
            .values()
            .filter_map(|p| {
                if p.id == id
                    || p.zone.id != zone.id
                    || !Self::collides(p, now)
                    || p.immune_until.is_some_and(|t| now < t)
                {
                    return None;
                }
                let (dx, dz) = (p.x - from.x, p.z - from.z);
                let distance = dx.hypot(dz);
                if !(0.001..=1.5).contains(&distance)
                    || dx * sx + dz * sz < distance * std::f64::consts::FRAC_1_SQRT_2
                {
                    return None;
                }
                let (dx, dz) = (dx / distance, dz / distance);
                let end = crate::vehicles::knock_landing(zone, from.x, from.z, dx, dz, distance);
                if (end.0 - p.x).hypot(end.1 - p.z) > 0.001 {
                    return None;
                }
                Some((distance, p.n, p.id.clone(), dx, dz))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        if let Some((_, _, victim, dx, dz)) = target {
            self.settle_chant(&victim, now);
            let msg =
                vehicles::knock_player(self.players.get_mut(&victim).unwrap(), dx, dz, 1.5, now);
            self.broadcast(msg, now, |p| p.zone.id == zone.id);
            self.count_title(id, "kicker", now);
        }
    }

    /// 改名：同名不廣播、不扣額度；額度用完則忽略；否則對同房所有人（含本人、不分場景）廣播 `name`。之後的 welcome／join 快照帶新名字。
    fn rename(&mut self, who: &Who, name: String, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.name == name {
            return;
        }
        if !p.take_rename(now) {
            // 超過額度：忽略（不關閉連線），計入既有的速率限制計數。
            self.metrics.rate_limited();
            return;
        }
        p.name = name.clone();
        let message = ServerMessage::Name {
            id: who.id.clone(),
            name,
        };
        self.broadcast(message, now, |_| true);
    }

    fn chat(&mut self, who: &Who, text: String, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if !p.chat_bucket.take(now) {
            self.metrics.rate_limited();
            return;
        }
        let message = ServerMessage::Chat {
            id: who.id.clone(),
            text,
            at: now_ms(),
        };
        self.broadcast(message, now, |_| true);
    }

    fn change_broom(&mut self, who: &Who, op: BroomOp, now: Instant) {
        let Some(p) = self.live(who) else { return };
        let (x, z) = (p.x, p.z);
        let eligible = p.zone.id == "courtyard" && Self::collides(p, now);
        let (shed_x, shed_z) = world::TOOL_SHED_ENTRANCE;
        let at_shed = (x - shed_x).hypot(z - shed_z) <= 2.0;
        let held = p.broom;
        let valid = eligible
            && match &op {
                BroomOp::Take => !held && at_shed,
                BroomOp::Return => held && at_shed,
                BroomOp::Drop => held,
                BroomOp::Give(to) => {
                    held && self.players.get(to).is_some_and(|other| {
                        other.zone.id == "courtyard"
                            && Self::collides(other, now)
                            && !other.broom
                            && (other.x - x).hypot(other.z - z) <= 2.0
                    })
                }
            };
        if !valid {
            self.send_to(
                &who.id,
                ServerMessage::Error {
                    code: "broom_unavailable".into(),
                    message: "Broom unavailable".into(),
                },
                now,
            );
            return;
        }
        let held = matches!(op, BroomOp::Take);
        self.players.get_mut(&who.id).unwrap().broom = held;
        let to = if let BroomOp::Give(to) = op {
            self.players.get_mut(&to).unwrap().broom = true;
            Some(to)
        } else {
            None
        };
        self.broadcast(
            ServerMessage::Broom {
                id: who.id.clone(),
                held,
                to,
            },
            now,
            |_| true,
        );
    }

    /// 更換衣裝：與目前相同不廣播；否則保存並廣播給同房所有在線玩家（不分場景、含本人）。
    fn set_outfit(&mut self, who: &Who, outfit: u8, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.outfit == outfit {
            return;
        }
        p.outfit = outfit;
        let message = ServerMessage::Outfit {
            id: who.id.clone(),
            outfit,
        };
        self.broadcast(message, now, |_| true);
    }

    /// 更新功德值：與目前相同不廣播；否則保存並廣播給同房所有在線玩家（不分場景、含本人）。
    fn set_merit(&mut self, who: &Who, merit: u32, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.merit == merit {
            return;
        }
        p.merit = merit;
        let message = ServerMessage::Merit {
            id: who.id.clone(),
            merit,
        };
        self.broadcast(message, now, |_| true);
    }

    /// 手動開關廟會：記住並廣播給全房，並當下執行 `check_session`（關閉時立刻下車與淡出）。
    /// 不能只靠下一個 tick 取樣：兩個 tick 之間的「開 → 領車 → 關」會被 tick 看成一直關著而漏掉。
    fn set_fair(&mut self, who: &Who, open: bool, now: Instant) {
        if self.live(who).is_none() {
            return;
        }
        self.fair_override = Some(open);
        self.broadcast(ServerMessage::Fair { open }, now, |_| true);
        self.check_session(now);
    }

    /// 切換演武場佈置：只接受目前在演武場的玩家、且與目前不同；否則靜默丟棄。
    fn set_arena(&mut self, who: &Who, layout: u8, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.zone.id != world::ARENA.id || layout == self.arena_layout {
            return;
        }
        self.set_match(who, false, now);
        self.arena_layout = layout;
        self.broadcast(ServerMessage::Arena { layout }, now, |_| true);
    }

    fn switch_zone(&mut self, who: &Who, target: &str, now: Instant) {
        self.settle_chant(&who.id, now);
        let Some(p) = self.live(who) else { return };
        if p.riding.is_some() {
            let error = ServerMessage::Error {
                code: "dismount_first".into(),
                message: "請先下車再離開".into(),
            };
            self.send_to(&who.id, error, now);
            return;
        }
        let allowed = world::zone(target).and_then(|zone| {
            p.zone
                .portals
                .iter()
                .find(|portal| {
                    portal.to == zone.id && portal.rect.grow(PORTAL_TOLERANCE).contains(p.x, p.z)
                })
                .map(|portal| (zone, portal.spawn))
        });
        let Some((zone, spawn)) = allowed else {
            let error = ServerMessage::Error {
                code: "invalid_zone".into(),
                message: "Zone change not allowed here".into(),
            };
            self.send_to(&who.id, error, now);
            return;
        };
        // 位置改為伺服器端的出入口落點，不採用客戶端送來的座標。
        p.chant_at = None;
        (p.zone, p.x, p.z, p.heading) = (zone, spawn.x, spawn.z, spawn.heading);
        p.budget = BUDGET_START;
        p.moving = false;
        p.dirty = false;
        p.last_at = now;
        p.last_pos_msg = now;
        p.sport_position = None;
        p.velocity = (0., 0.);
        p.trail = [(spawn.x, spawn.z); 4];
        p.trail_len = 1;
        p.correction_pending = false;
        let message = ServerMessage::Zone {
            id: who.id.clone(),
            zone: zone.id.into(),
            x: spawn.x,
            z: spawn.z,
            heading: spawn.heading,
        };
        if zone.id == world::ARENA.id {
            self.game.remove_player(&who.id);
        }
        self.clear_sport_equipment_and_team(&who.id, now);
        // 先讓所有人知道換場景，再把新場景裡的其他玩家位置整批校正給切換者。
        self.broadcast(message, now, |_| true);
        if zone.id == world::COURTYARD.id {
            let all_cars: Vec<crate::protocol::CarState> =
                self.vehicles.cars().map(Into::into).collect();
            let msg = ServerMessage::Cars {
                ack: 0,
                cars: all_cars,
            };
            self.send_to(&who.id, msg, now);
            if let Some(p) = self.players.get_mut(&who.id) {
                p.needs_cars_sync = false;
            }
        }
        let states = self.states(true);
        self.send_batch(&who.id, &states, true, now);
    }

    /// 送一則 `sync`（整個場景的其他玩家）或 `moves`（本 tick 有變動的其他玩家）給收件人。
    /// 放不進佇列時（可丟棄）標記之後改送 sync；對方已斷線則進入保留期。
    fn send_batch(&mut self, id: &str, states: &[TickState], sync: bool, now: Instant) {
        let Some(r) = self.players.get_mut(id) else {
            return;
        };
        let Some(link) = &r.link else { return };
        let others = states.iter().filter(|s| s.zone == r.zone.id && s.n != r.n);
        let message = if sync {
            ServerMessage::Sync {
                m: others.map(|s| s.tuple).collect(),
            }
        } else {
            let m: Vec<_> = others.filter(|s| s.dirty).map(|s| s.tuple).collect();
            if m.is_empty() {
                return;
            }
            ServerMessage::Moves { m }
        };
        match link.tx.try_send(message) {
            Ok(()) => {
                if sync {
                    r.needs_sync = false;
                }
            }
            Err(TrySendError::Full(_)) => {
                r.needs_sync = true;
                self.metrics.batch_dropped(sync);
            }
            Err(TrySendError::Closed(_)) => self.detach(id, now),
        }
    }

    fn states(&self, full: bool) -> Vec<TickState> {
        self.players
            .values()
            .filter(|p| p.riding.is_none() && (full || p.dirty))
            .map(|p| TickState {
                n: p.n,
                zone: p.zone.id,
                tuple: tuple(p),
                dirty: p.dirty,
            })
            .collect()
    }

    fn tick(&mut self, now: Instant) {
        // 連線已消失但還沒收到 Disconnect（例如恢復失敗後的殘留）：同樣進入保留期。
        let closed: Vec<String> = self
            .players
            .values()
            .filter(|p| p.link.as_ref().is_some_and(|l| l.tx.is_closed()))
            .map(|p| p.id.clone())
            .collect();
        for id in closed {
            self.detach(&id, now);
        }
        let finished: Vec<_> = self
            .players
            .values_mut()
            .filter_map(|p| p.take_finished_chant(now).then(|| p.id.clone()))
            .collect();
        for id in finished {
            self.count_title(&id, "chant", now);
        }
        let expired: Vec<String> = self
            .players
            .values()
            .filter(|p| p.grace_until.is_some_and(|t| t <= now))
            .map(|p| p.id.clone())
            .collect();
        for id in expired {
            if let Some(p) = self.players.remove(&id) {
                self.vehicles.set_walker(p.n, None);
            }
            self.broadcast(ServerMessage::Leave { id }, now, |_| true);
        }
        self.check_session(now);
        self.cleanup_expired_cars(now);
        // 停止看門狗
        for p in self.players.values_mut() {
            if p.moving && now.saturating_duration_since(p.last_pos_msg) > self.config.stale_move {
                p.moving = false;
                p.dirty = true;
            }
        }

        // 每 tick 呼叫 separate 分離玩家
        for z in world::ZONES {
            let mut bodies: Vec<crate::collide::Body> = self
                .players
                .values()
                .filter(|p| p.zone.id == z.id && Self::collides(p, now))
                .map(|p| crate::collide::Body {
                    n: p.n,
                    x: p.x,
                    z: p.z,
                })
                .collect();
            bodies.sort_by_key(|b| b.n);
            if bodies.len() > 1 {
                let moved = crate::collide::separate(&bodies, |x, z_coord| z.is_valid(x, z_coord));
                for m in moved {
                    if let Some(p) = self
                        .players
                        .values_mut()
                        .find(|p| p.n == m.n && p.zone.id == z.id)
                    {
                        p.x = m.x;
                        p.z = m.z;
                        p.dirty = true;
                        p.correction_pending = true;
                    }
                }
            }
        }
        let corrections: Vec<_> = self
            .players
            .values_mut()
            .filter(|p| p.link.is_some() && p.correction_pending)
            .filter_map(|p| {
                p.take_correction(now)
                    .map(|correction| (p.id.clone(), correction))
            })
            .collect();
        for (id, correction) in corrections {
            self.send_correction(&id, correction, now);
        }

        let full = self
            .players
            .values()
            .any(|p| p.link.is_some() && p.needs_sync);
        let states = self.states(full);
        for p in self.players.values_mut() {
            p.dirty = false;
        }
        if full || !states.is_empty() {
            let recipients: Vec<_> = self
                .players
                .values()
                .filter(|p| p.link.is_some())
                .map(|p| (p.id.clone(), p.needs_sync))
                .collect();
            for (id, sync) in recipients {
                self.send_batch(&id, &states, sync, now);
            }
        }
        for p in self.players.values_mut() {
            p.push_trail();
        }
    }
}

/// 物理 tick 醒來一次要跑幾步：本步加上落後的整數步數，最多 `max` 步（至少 1 步）。
pub(crate) fn catch_up_steps(lag: Duration, step: Duration, max: u32) -> u32 {
    let behind = lag.as_nanos() / step.as_nanos().max(1);
    (1 + behind).min(u128::from(max.max(1))) as u32
}

async fn run_room(
    no: u64,
    config: RoomConfig,
    mut rx: mpsc::Receiver<RoomCommand>,
    metrics: Arc<Metrics>,
) {
    let mut room = Room::new(no, config, metrics);
    let mut counted = None;
    let mut empty_since = Some(Instant::now());
    let mut tick = interval(config.tick);
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

    let p_params = params();
    let step_duration = Duration::from_nanos(1_000_000_000 / p_params.physics.hz as u64);
    let mut physics_tick = interval(step_duration);
    // Skip：錯過的 tick 不連續補發，下一次對齊到原本的節拍；補幾步由 catch_up_steps 依落後量決定。
    physics_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut sports_tick = interval(Duration::from_secs_f64(crate::ball::BALL_DT));
    sports_tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let max_steps = p_params.physics.max_catch_up_steps;

    loop {
        tokio::select! {
            command = rx.recv() => {
                let Some(command) = command else { break };
                let now = Instant::now();
                match command {
                    RoomCommand::Join { name, auth, outfit, merit, outbound, reply } => {
                        if reply.is_closed() || outbound.is_closed() { let _ = reply.send(None); continue; }
                        match room.join(name, auth, outfit, merit, outbound, now) {
                            Some(who) => {
                                let id = who.id.clone();
                                if reply.send(Some(who)).is_err() {
                                    room.players.remove(&id);
                                } else if let Some(p) = room.players.get(&id) {
                                    let join = ServerMessage::Join { player: Room::snapshot(p) };
                                    room.broadcast(join, now, |q| q.id != id);
                                }
                            }
                            None => { let _ = reply.send(None); }
                        }
                    }
                    RoomCommand::Resume { token, name, auth, outfit, merit, outbound, reply } => {
                        let _ = reply.send(room.resume(&token, name, auth, outfit, merit, outbound, now));
                    }
                    RoomCommand::Disconnect(who) => {
                        if room.live(&who).is_some() { room.detach(&who.id, now); }
                    }
                    RoomCommand::Position { who, x, z, heading, moving, at } => room.position(&who, x, z, heading, moving, at),
                    RoomCommand::Action { who, req_id, action, direction } => room.action(&who, req_id, action, direction, now),
                    RoomCommand::Zone { who, zone } => room.switch_zone(&who, &zone, now),
                    RoomCommand::Broom { who, op } => room.change_broom(&who, op, now),
                    RoomCommand::Rename { who, name } => room.rename(&who, name, now),
                    RoomCommand::Chat { who, text } => room.chat(&who, text, now),
                    RoomCommand::Outfit { who, outfit } => room.set_outfit(&who, outfit, now),
                    RoomCommand::Title { who, track } => room.set_title(&who, track, now),
                    RoomCommand::Merit { who, merit } => room.set_merit(&who, merit, now),
                    RoomCommand::Fair { who, open } => room.set_fair(&who, open, now),
                    RoomCommand::Team { who, team } => room.set_team(&who, team, now),
                    RoomCommand::Match { who, on } => room.set_match(&who, on, now),
                    RoomCommand::Arena { who, layout } => room.set_arena(&who, layout, now),
                    RoomCommand::Claim { who, kind } => {
                        let kind = kind.unwrap_or_else(|| room.roll_kind());
                        room.claim(&who, kind, now)
                    }
                    RoomCommand::Ride { who, car } => room.ride(&who, car, now),
                    RoomCommand::Drive { who, seq, dir, mag } => room.drive(&who, seq, dir, mag, now),
                }
            }
            _ = sports_tick.tick(), if room.game.on() => room.tick_match(Instant::now()),
            deadline = physics_tick.tick() => {
                let now = Instant::now();
                // 依排定時間的落後量補步（含本步），最多 maxCatchUpSteps 步；更久的落後直接放棄。
                let steps = catch_up_steps(now.saturating_duration_since(deadline), step_duration, max_steps);
                for _ in 0..steps {
                    if !room.should_physics_step() {
                        break;
                    }
                    let started = std::time::Instant::now();
                    room.physics_step(now);
                    room.metrics.physics_done(started.elapsed());
                }
            }
            _ = tick.tick() => {
                let started = std::time::Instant::now();
                room.tick(Instant::now());
                room.metrics.tick_done(started.elapsed());
            }
        }
        let roster = Some(room.players.len());
        if roster != counted {
            room.metrics.room_occupancy(counted, roster);
            counted = roster;
        }
        if room.players.is_empty() {
            let since = empty_since.get_or_insert_with(Instant::now);
            if since.elapsed() >= ROOM_IDLE {
                break;
            }
        } else {
            empty_since = None;
        }
    }
    room.metrics.room_occupancy(counted, None);
}

/// 出生點最多抽幾個候選位置。
const SPAWN_TRIES: usize = 11;

/// 從候選的出生 x 裡挑一個：第一個離最近的人至少 `MIN_DIST` 的直接採用；
/// 全都擠（那一排站滿了）就取離最近的人最遠的那個，剩下的重疊由每 tick 的分離推開。
/// `nearest(x)` 回傳該位置到最近玩家的距離（沒有人時為無限大）。
fn least_crowded(candidates: impl Iterator<Item = f64>, nearest: impl Fn(f64) -> f64) -> f64 {
    let mut best = (0.0, f64::NEG_INFINITY);
    for x in candidates {
        let d = nearest(x);
        if d >= crate::collide::MIN_DIST {
            return x;
        }
        if d > best.1 {
            best = (x, d);
        }
    }
    best.0
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod vehicle_tests;
