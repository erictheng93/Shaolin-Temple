use super::*;
use crate::protocol::{CarSnapshot, MAX_MESSAGE_BYTES};
use std::f64::consts::PI;
use tokio::time::sleep;

#[test]
#[allow(clippy::approx_constant)] // 同上
fn full_room_welcome_fits_message_limit() {
    // 最壞情況：16 個 4-byte 字元的名稱、公分精度的座標與面向、整數毫秒的時間、最大的短編號。
    // zone 與動作 id 限於已知場景與允許清單（取其中最長者）；加上滿額 10 台車的快照（面向取到千分位）。
    // welcome 不帶功德與稱號。
    let n = -19.99;
    let heading = -3.14;
    let ts = 1_700_000_000_000.0;
    let longest = |names: &[&'static str]| {
        names
            .iter()
            .max_by_key(|s| s.len())
            .map(|s| s.to_string())
            .unwrap()
    };
    let zone_ids: Vec<_> = world::ZONES.iter().map(|z| z.id).collect();
    let player = PlayerSnapshot {
        zone: Some(longest(&zone_ids)),
        id: format!("p-{:032x}", u128::MAX),
        n: crate::protocol::MAX_SHORT_ID,
        name: "😀".repeat(16),
        x: n,
        z: n,
        heading,
        action: Some(PlayerAction {
            id: longest(&world::ACTIONS),
            started_at: ts,
        }),
        outfit: crate::protocol::OUTFIT_COUNT - 1,
        // welcome 不帶功德（以後續 merit 訊息補送），所以最壞情境沒有 merit 欄位。
        merit: 0,
        title: None,
        broom: true,
        team: 2,
        hold: 3,
    };
    let car = CarSnapshot {
        c: 15,
        kind: 3,
        driver: Some(format!("p-{:032x}", u128::MAX)),
        x: n,
        z: n,
        heading: -3.142,
        fade_at: Some(ts),
    };
    let welcome = ServerMessage::Welcome {
        self_id: player.id.clone(),
        room: format!("room-{}", u64::MAX),
        resume_token: format!("{:x}.{:032x}", u64::MAX, u128::MAX),
        server_time: ts,
        auth: AuthKind::Google,
        players: vec![player; MAX_ROOM_CAPACITY],
        cars: vec![car; 10],
    };
    let bytes = serde_json::to_string(&welcome).unwrap().len();
    println!("full room welcome: {bytes} bytes");
    assert!(bytes <= MAX_MESSAGE_BYTES, "{bytes} > {MAX_MESSAGE_BYTES}");
}

// ---- 測試輔助 ----

const TICK: Duration = Duration::from_millis(100);
type RoomTx = mpsc::Sender<RoomCommand>;

fn spawn_room(config: RoomConfig) -> RoomTx {
    let (tx, rx) = mpsc::channel(128);
    tokio::spawn(run_room(1, config, rx, Default::default()));
    tx
}

struct Client {
    room: RoomTx,
    who: Who,
    rx: Outbound,
    n: u8,
    token: String,
    zone: String,
    outfit: u8,
    x: f64,
    z: f64,
}
impl Client {
    fn from_welcome(room: &RoomTx, who: Who, mut rx: Outbound) -> Self {
        let ServerMessage::Welcome {
            players,
            resume_token,
            ..
        } = rx.try_recv().unwrap()
        else {
            panic!("first message must be welcome");
        };
        let me = players.iter().find(|p| p.id == who.id).unwrap();
        Self {
            room: room.clone(),
            n: me.n,
            outfit: me.outfit,
            x: me.x,
            z: me.z,
            zone: me.zone.clone().unwrap(),
            token: resume_token,
            who,
            rx,
        }
    }
    fn drain(&mut self) -> Vec<ServerMessage> {
        std::iter::from_fn(|| self.rx.try_recv().ok()).collect()
    }
    /// 一直收（丟棄途中的其他訊息），直到收到短編號 `n` 位於 (x, z) 的 `moves`。
    /// 以事件而非時間判斷「該位置已廣播」：測試的 sleep 常與房間 tick 落在同一個虛擬瞬間，
    /// 誰先執行不固定，只 sleep 一個 tick 不保證那個 tick 已經送出。
    /// 位置被伺服器拒絕時永遠等不到，1 秒（虛擬時間）後失敗。
    async fn recv_move_of(&mut self, n: u8, x: f64, z: f64) {
        let target = (n, round2(x), round2(z));
        let wait = async {
            loop {
                match self.rx.recv().await.expect("room closed") {
                    ServerMessage::Moves { m } if m.iter().any(|t| (t.0, t.1, t.2) == target) => {
                        return;
                    }
                    _ => {}
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(1), wait)
            .await
            .unwrap_or_else(|_| panic!("no moves with {target:?}"));
    }
    async fn position(&self, x: f64, z: f64, heading: f64, moving: bool) {
        let command = RoomCommand::Position {
            who: self.who.clone(),
            x,
            z,
            heading,
            moving,
            at: Instant::now(),
        };
        self.room.send(command).await.unwrap();
    }
    async fn action(&self, req_id: &str, action: &str, data_ok: bool) {
        let command = RoomCommand::Action {
            who: self.who.clone(),
            req_id: req_id.into(),
            action: action.into(),
            direction: data_ok.then_some(0.),
        };
        self.room.send(command).await.unwrap();
    }
    async fn outfit(&self, outfit: u8) {
        let command = RoomCommand::Outfit {
            who: self.who.clone(),
            outfit,
        };
        self.room.send(command).await.unwrap();
    }
    async fn merit(&self, merit: u32) {
        let command = RoomCommand::Merit {
            who: self.who.clone(),
            merit,
        };
        self.room.send(command).await.unwrap();
    }
    async fn arena(&self, layout: u8) {
        let command = RoomCommand::Arena {
            who: self.who.clone(),
            layout,
        };
        self.room.send(command).await.unwrap();
    }
    /// 走到山門前並進演武場（以虛擬時間等待，讓速度驗證放行），回到清空訊息的狀態。
    async fn enter_arena(&mut self) {
        for z in [14.0, 17.6] {
            sleep(Duration::from_secs(2)).await;
            self.position(0.0, z, 0.0, false).await;
        }
        self.zone("arena").await;
        sleep(TICK).await;
        self.drain();
    }
    async fn zone(&self, zone: &str) {
        let command = RoomCommand::Zone {
            who: self.who.clone(),
            zone: zone.into(),
        };
        self.room.send(command).await.unwrap();
    }
    async fn disconnect(&self) {
        self.room
            .send(RoomCommand::Disconnect(self.who.clone()))
            .await
            .unwrap();
    }
    /// 走到殿門口並進殿（以虛擬時間等待，讓速度驗證放行），回到清空訊息的狀態。
    /// 從出生點走到殿門：繞過香爐，每段都在移動額度內。
    async fn walk_to_door(&self) {
        for (x, z) in [(2.0, 5.0), (2.0, -4.0), (0.0, -5.6)] {
            sleep(Duration::from_secs(2)).await;
            self.position(x, z, PI, false).await;
        }
        sleep(TICK).await;
    }
    async fn enter_hall(&mut self) {
        self.walk_to_door().await;
        self.zone("hall").await;
        sleep(TICK).await;
        self.drain();
    }
}
/// 以預設衣裝（0）加入。
async fn join(
    room: &RoomTx,
    name: &str,
    auth: AuthKind,
    out: mpsc::Sender<ServerMessage>,
) -> Option<Who> {
    super::join(room, name, auth, 0, 0, out).await
}
async fn join_with(
    room: &RoomTx,
    name: &str,
    outfit: u8,
    out: mpsc::Sender<ServerMessage>,
) -> Option<Who> {
    super::join(room, name, AuthKind::Guest, outfit, 0, out).await
}
async fn join_with_merit(
    room: &RoomTx,
    name: &str,
    merit: u32,
    out: mpsc::Sender<ServerMessage>,
) -> Option<Who> {
    super::join(room, name, AuthKind::Guest, 0, merit, out).await
}
async fn connect_with(room: &RoomTx, capacity: usize) -> Client {
    let (out, rx) = mpsc::channel(capacity);
    let who = join(room, "測試", AuthKind::Guest, out).await.unwrap();
    Client::from_welcome(room, who, rx)
}
async fn connect(room: &RoomTx) -> Client {
    connect_with(room, 64).await
}
async fn resume(room: &RoomTx, token: &str) -> Option<Client> {
    resume_full(room, token, "測試", AuthKind::Guest, None).await
}
async fn resume_with(room: &RoomTx, token: &str, outfit: Option<u8>) -> Option<Client> {
    resume_full(room, token, "測試", AuthKind::Guest, outfit).await
}
async fn resume_merit(room: &RoomTx, token: &str, merit: Option<u32>) -> Option<Client> {
    let (outbound, rx) = mpsc::channel(64);
    let (reply, received) = oneshot::channel();
    room.send(RoomCommand::Resume {
        token: token.into(),
        name: "測試".into(),
        auth: AuthKind::Guest,
        outfit: None,
        merit,
        outbound,
        reply,
    })
    .await
    .unwrap();
    let who = received.await.unwrap()?;
    Some(Client::from_welcome(room, who, rx))
}
async fn resume_as(room: &RoomTx, token: &str, name: &str, auth: AuthKind) -> Option<Client> {
    resume_full(room, token, name, auth, None).await
}
async fn resume_full(
    room: &RoomTx,
    token: &str,
    name: &str,
    auth: AuthKind,
    outfit: Option<u8>,
) -> Option<Client> {
    let (outbound, rx) = mpsc::channel(64);
    let (reply, received) = oneshot::channel();
    room.send(RoomCommand::Resume {
        token: token.into(),
        name: name.into(),
        auth,
        outfit,
        merit: None,
        outbound,
        reply,
    })
    .await
    .unwrap();
    let who = received.await.unwrap()?;
    Some(Client::from_welcome(room, who, rx))
}

fn kind(m: &ServerMessage) -> &'static str {
    match m {
        ServerMessage::Welcome { .. } => "welcome",
        ServerMessage::Join { .. } => "join",
        ServerMessage::Leave { .. } => "leave",
        ServerMessage::Move { .. } => "move",
        ServerMessage::Moves { .. } => "moves",
        ServerMessage::Sync { .. } => "sync",
        ServerMessage::Action { .. } => "action",
        ServerMessage::Ack { .. } => "ack",
        ServerMessage::Zone { .. } => "zone",
        ServerMessage::Pong { .. } => "pong",
        ServerMessage::Error { .. } => "error",
        ServerMessage::Chat { .. } => "chat",
        ServerMessage::Broom { .. } => "broom",
        ServerMessage::Outfit { .. } => "outfit",
        ServerMessage::Merit { .. } => "merit",
        ServerMessage::Name { .. } => "name",
        ServerMessage::Car { .. } => "car",
        ServerMessage::CarGone { .. } => "carGone",
        ServerMessage::Knock { .. } => "knock",
        ServerMessage::Cars { .. } => "cars",
        ServerMessage::Fair { .. } => "fair",
        ServerMessage::Arena { .. } => "arena",
        ServerMessage::Match { .. } => "match",
        ServerMessage::Score { .. } => "score",
        ServerMessage::Balls { .. } => "balls",
        ServerMessage::Team { .. } => "team",
        ServerMessage::Hold { .. } => "hold",
        ServerMessage::Round { .. } => "round",
        ServerMessage::Title { .. } => "title",
        ServerMessage::Titles { .. } => "titles",
    }
}
fn kinds(messages: &[ServerMessage]) -> Vec<&'static str> {
    messages.iter().map(kind).collect()
}
fn count(messages: &[ServerMessage], wanted: &str) -> usize {
    messages.iter().filter(|m| kind(m) == wanted).count()
}
fn move_tuples(messages: &[ServerMessage]) -> Vec<MoveTuple> {
    messages
        .iter()
        .flat_map(|m| match m {
            ServerMessage::Moves { m } => m.clone(),
            _ => vec![],
        })
        .collect()
}
fn acks(messages: &[ServerMessage]) -> Vec<(String, bool, Option<String>)> {
    messages
        .iter()
        .filter_map(|m| match m {
            ServerMessage::Ack { req_id, ok, reason } => {
                Some((req_id.clone(), *ok, reason.clone()))
            }
            _ => None,
        })
        .collect()
}
fn ack(req_id: &str, ok: bool, reason: Option<&str>) -> (String, bool, Option<String>) {
    (req_id.into(), ok, reason.map(Into::into))
}

// ---- 協定增修：短編號 ----

#[tokio::test(start_paused = true)]
async fn short_numbers_are_unique_recycled_and_kept_across_resume() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let b = connect(&room).await;
    let c = connect(&room).await;
    assert_eq!([a.n, b.n, c.n], [0, 1, 2]);
    // 其他人收到的 join 帶著同一個 n
    sleep(TICK).await;
    let joins: Vec<_> = a
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::Join { player } => Some((player.id, player.n)),
            _ => None,
        })
        .collect();
    assert_eq!(joins, [(b.who.id.clone(), 1), (c.who.id.clone(), 2)]);
    // 斷線保留期間仍佔著編號，新加入的人不會拿到 1
    b.disconnect().await;
    sleep(TICK).await;
    let d = connect(&room).await;
    assert_eq!(d.n, 3);
    // 保留期滿 b 離開，編號 1 回收
    sleep(Duration::from_secs(31)).await;
    let e = connect(&room).await;
    assert_eq!(e.n, 1);
    // 恢復沿用原編號
    c.disconnect().await;
    sleep(TICK).await;
    let c2 = resume(&room, &c.token).await.unwrap();
    assert_eq!((c2.who.id.as_str(), c2.n), (c.who.id.as_str(), 2));
}

// ---- T5：tick、批次、只送變動 ----

#[tokio::test(start_paused = true)]
async fn only_the_mover_is_sent_once_per_tick_rounded_and_stop_is_sent_once() {
    let room = spawn_room(RoomConfig::new(50));
    let mut clients = Vec::new();
    for _ in 0..50 {
        clients.push(connect_with(&room, 512).await);
    }
    let ns: Vec<u8> = clients.iter().map(|c| c.n).collect();
    let mut positions: Vec<f64> = clients.iter().map(|c| c.x).collect();
    loop {
        let mut any_moves = false;
        for _ in 0..50 {
            sleep(TICK).await;
            for c in &mut clients {
                for msg in c.drain() {
                    any_moves = true;
                    if let ServerMessage::Moves { m } = msg {
                        for entry in m {
                            if let Some(idx) = ns.iter().position(|&n| n == entry.0) {
                                positions[idx] = entry.1;
                            }
                        }
                    }
                }
            }
        }
        if !any_moves {
            break;
        }
    }
    sleep(Duration::from_secs(1)).await;
    clients.iter_mut().for_each(|c| _ = c.drain());
    let (mover_idx, &mover_x) = positions
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.total_cmp(b.1))
        .unwrap();
    let mover_n = clients[mover_idx].n;
    let (x, z) = (mover_x + 0.123_456, 11.0 - 0.014_9);
    clients[mover_idx].position(x, z, 7.0, true).await;
    sleep(TICK * 2).await;
    let expected = (
        mover_n,
        round2(x),
        round2(z),
        round2(7.0 - 2.0 * PI),
        Moving::Moving,
    );
    for (i, c) in clients.iter_mut().enumerate() {
        let got = c.drain();
        if i == mover_idx {
            assert!(got.is_empty(), "the mover does not receive itself");
        } else {
            assert_eq!(kinds(&got), ["moves"], "client {i}");
            assert_eq!(move_tuples(&got), [expected], "client {i}");
        }
    }
    // 靜止不再重送
    sleep(TICK * 5).await;
    assert!(clients.iter_mut().all(|c| c.drain().is_empty()));
    // 停下時送一次 moving: 0，之後不再重送（重複的 stop 沒有變化，也不送）
    clients[mover_idx].position(x, z, 7.0, false).await;
    clients[mover_idx].position(x, z, 7.0, false).await;
    sleep(TICK * 2).await;
    for (i, c) in clients
        .iter_mut()
        .enumerate()
        .filter(|(i, _)| *i != mover_idx)
    {
        let got = move_tuples(&c.drain());
        assert_eq!(got.len(), 1, "client {i}");
        assert_eq!(got[0].4, Moving::Stopped);
    }
    sleep(TICK * 20).await;
    assert!(clients.iter_mut().all(|c| c.drain().is_empty()));
}

#[tokio::test(start_paused = true)]
async fn tick_rate_follows_config() {
    for period in [TICK, TICK / 2] {
        let room = spawn_room(RoomConfig {
            tick: period,
            ..RoomConfig::new(50)
        });
        let mover = connect(&room).await;
        let mut watcher = connect(&room).await;
        watcher.position(watcher.x, 10.3, 0.0, false).await;
        sleep(TICK * 2).await;
        watcher.drain();
        let mut batches = 0;
        // 每 10 ms 一則位置，每個 tick 都有變動；10 秒內收到的 moves 則數 = tick 數
        for i in 0..1000 {
            let wiggle = f64::from(i % 2) * 0.02;
            mover.position(mover.x + wiggle, mover.z, 0.0, true).await;
            sleep(Duration::from_millis(10)).await;
            for m in watcher.drain() {
                assert_eq!(kind(&m), "moves");
                batches += 1;
            }
        }
        let expected = 10_000 / period.as_millis() as i64;
        assert!(
            (expected - 1..=expected + 1).contains(&batches),
            "{period:?}: {batches}"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn moves_and_actions_stay_in_zone_but_zone_join_leave_reach_everyone() {
    let room = spawn_room(RoomConfig::new(50));
    let mut yard = connect(&room).await;
    let mut yard_mover = connect(&room).await;
    let mut hall_a = connect(&room).await;
    let mut hall_b = connect(&room).await;
    hall_a.enter_hall().await;
    hall_b.enter_hall().await;
    sleep(Duration::from_secs(2)).await;
    yard.position(0.0, 8.0, 0.0, false).await;
    hall_b.position(1.5, 6.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    // 換場景的 zone 廣播，所有場景的人都收到（各兩則）
    assert_eq!(count(&yard.drain(), "zone"), 2);
    yard_mover.drain();
    hall_a.drain();
    hall_b.drain();
    // 殿內玩家移動、做動作：庭院玩家完全收不到，殿內另一人收到
    hall_a.position(0.3, 7.4, 0.0, true).await;
    hall_a.action("r1", "bow", true).await;
    sleep(TICK * 2).await;
    assert!(yard.drain().is_empty());
    assert!(yard_mover.drain().is_empty());
    let mut got = kinds(&hall_b.drain());
    got.sort(); // action 即時送出，moves 在 tick 送出，先後取決於 tick 落點
    assert_eq!(got, ["action", "moves"]);
    assert_eq!(kinds(&hall_a.drain()), ["ack"]);
    // 庭院玩家移動：殿內收不到
    let (x, z) = (yard_mover.x + 0.1, yard_mover.z);
    yard_mover.position(x, z, 0.0, true).await;
    sleep(TICK * 2).await;
    assert!(hall_a.drain().is_empty());
    assert!(hall_b.drain().is_empty());
    assert_eq!(kinds(&yard.drain()), ["moves"]);
    // join / leave 送給所有場景的人
    let late = connect(&room).await;
    sleep(TICK).await;
    for c in [&mut yard, &mut hall_a, &mut hall_b] {
        assert_eq!(count(&c.drain(), "join"), 1);
    }
    late.disconnect().await;
    sleep(Duration::from_secs(31)).await;
    for c in [&mut yard, &mut hall_a, &mut hall_b] {
        assert_eq!(count(&c.drain(), "leave"), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn courtyard_bell_reaches_every_zone_but_other_actions_stay_in_zone() {
    let room = spawn_room(RoomConfig::new(50));
    let mut ringer = connect(&room).await;
    let mut yard = connect(&room).await;
    let mut hall = connect(&room).await;
    hall.enter_hall().await;
    ringer.drain();
    yard.drain();
    // 庭院敲鐘：殿內與庭院的其他人都收到 action 幀，本人只收到 ack
    ringer.action("r1", "bell", true).await;
    sleep(TICK).await;
    let bell = world::action_code("bell").unwrap();
    for c in [&mut hall, &mut yard] {
        let got = c.drain();
        assert_eq!(kinds(&got), ["action"]);
        assert!(matches!(
            got[0],
            ServerMessage::Action { n, code, .. } if n == ringer.n && code == bell
        ));
    }
    assert_eq!(kinds(&ringer.drain()), ["ack"]);
    // 庭院合十：殿內收不到，庭院的人照常收到
    ringer.action("r2", "bow", true).await;
    sleep(TICK).await;
    assert!(hall.drain().is_empty());
    assert_eq!(kinds(&yard.drain()), ["action"]);
    assert_eq!(kinds(&ringer.drain()), ["ack"]);
    // 殿內送出 bell（不合法的位置）：不全房廣播，庭院收不到
    hall.action("r1", "bell", true).await;
    sleep(TICK).await;
    assert!(ringer.drain().is_empty());
    assert!(yard.drain().is_empty());
    assert_eq!(kinds(&hall.drain()), ["ack"]);
}

#[tokio::test(start_paused = true)]
async fn zone_change_broadcasts_zone_then_syncs_the_switcher() {
    let room = spawn_room(RoomConfig::new(50));
    let mut yard = connect(&room).await;
    let mut hall = connect(&room).await;
    let mut mover = connect(&room).await;
    hall.enter_hall().await;
    sleep(Duration::from_secs(1)).await;
    hall.position(1.5, 7.4, PI, false).await;
    sleep(TICK).await;
    yard.drain();
    hall.drain();
    mover.drain();
    // 離殿門太遠（伺服器依速度上限拒絕該位置）時，位置仍在庭院中央
    mover.position(0.0, -5.6, PI, false).await;
    mover.walk_to_door().await;
    // 走到門口的最後一個位置是庭院內的正常更新，庭院的人會在某個 tick 收到；先等它送達再清空，
    // 之後 mover 沒有未廣播的變動，切換場景前後 yard 不該再收到 moves。
    yard.recv_move_of(mover.n, 0.0, -5.6).await;
    yard.drain();
    mover.drain();
    mover.zone("hall").await;
    sleep(TICK * 2).await;
    // 切換者：先 zone（含伺服器落點），再 sync（殿內的另一位玩家，不含自己）
    let got = mover.drain();
    assert_eq!(kinds(&got), ["zone", "sync"]);
    let ServerMessage::Zone {
        id,
        zone,
        x,
        z,
        heading,
    } = &got[0]
    else {
        panic!()
    };
    assert_eq!(
        (id.as_str(), zone.as_str(), *x, *z, *heading),
        (mover.who.id.as_str(), "hall", 0.0, 7.4, PI)
    );
    let ServerMessage::Sync { m } = &got[1] else {
        panic!()
    };
    assert_eq!(m.len(), 1);
    assert_eq!((m[0].0, m[0].4), (hall.n, Moving::Stopped));
    // 其他人只收到 zone
    assert_eq!(kinds(&hall.drain()), ["zone"]);
    assert_eq!(kinds(&yard.drain()), ["zone"]);
}

#[tokio::test(start_paused = true)]
async fn courtyard_gate_leads_to_arena_and_back() {
    let room = spawn_room(RoomConfig::new(50));
    let mut p = connect(&room).await;
    assert_eq!(kinds(&p.drain()), ["titles"]);
    // 庭院中央不能直接進演武場
    p.zone("arena").await;
    sleep(TICK).await;
    let got = p.drain();
    assert!(
        matches!(&got[..], [ServerMessage::Error { code, .. }] if code == "invalid_zone"),
        "{got:?}"
    );
    // 走到山門前（每段都在移動額度內）
    for z in [14.0, 17.6] {
        sleep(Duration::from_secs(2)).await;
        p.position(0.0, z, 0.0, false).await;
    }
    sleep(TICK).await;
    p.drain();
    p.zone("arena").await;
    sleep(TICK).await;
    let got = p.drain();
    assert!(
        matches!(&got[0], ServerMessage::Zone { zone, x, z, heading, .. }
            if (zone.as_str(), *x, *z, *heading) == ("arena", 0.0, -10.0, 0.0)),
        "{got:?}"
    );
    // 走到北側門洞前回庭院，落點在山門前面向主殿
    for z in [-11.6] {
        sleep(Duration::from_secs(2)).await;
        p.position(0.0, z, PI, false).await;
    }
    p.zone("courtyard").await;
    sleep(TICK).await;
    let got = p.drain();
    assert!(
        matches!(&got[0], ServerMessage::Zone { zone, x, z, heading, .. }
            if (zone.as_str(), *x, *z, *heading) == ("courtyard", 0.0, 15.8, PI)),
        "{got:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn only_portal_positions_may_change_zone() {
    let room = spawn_room(RoomConfig::new(50));
    let mut p = connect(&room).await;
    assert_eq!(kinds(&p.drain()), ["titles"]);
    // 庭院中央、未知場景、同一場景：invalid_zone，維持原場景
    for zone in ["hall", "nowhere", "courtyard"] {
        p.zone(zone).await;
        sleep(TICK).await;
        let got = p.drain();
        assert!(
            matches!(&got[..], [ServerMessage::Error { code, .. }] if code == "invalid_zone"),
            "{zone}: {got:?}"
        );
    }
    // 超出殿門邊界 0.60 公尺，超過伺服器容許範圍
    p.walk_to_door().await;
    p.position(0.0, -4.05, PI, false).await;
    p.zone("hall").await;
    sleep(TICK).await;
    assert_eq!(count(&p.drain(), "error"), 1);
    // 容許誤差內成功，且位置是伺服器的落點
    p.position(0.0, -4.25, PI, false).await;
    p.zone("hall").await;
    sleep(TICK).await;
    let got = p.drain();
    assert!(
        matches!(got[0], ServerMessage::Zone { x, z, .. } if (x, z) == (0.0, 7.4)),
        "{got:?}"
    );
    // 殿內中央不能出殿；站在門口可以，落點為庭院的殿前
    p.zone("courtyard").await;
    sleep(TICK).await;
    assert_eq!(count(&p.drain(), "error"), 1);
    p.position(0.0, 8.5, 0.0, false).await;
    p.zone("courtyard").await;
    sleep(TICK).await;
    let got = p.drain();
    assert!(
        matches!(got[0], ServerMessage::Zone { x, z, heading, .. } if (x, z, heading) == (0.0, -3.6, 0.0)),
        "{got:?}"
    );
}

// ---- T4：位置驗證 ----

#[tokio::test(start_paused = true)]
async fn positions_are_clamped_rejected_and_use_each_zones_bounds() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(TICK).await;
    watcher.drain();
    // 越界但距離合理：夾回邊界（庭院 z 最大 18）
    sleep(Duration::from_secs(3)).await;
    a.position(a.x, 18.4, 0.0, false).await;
    sleep(TICK * 2).await;
    let got = move_tuples(&watcher.drain());
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].1, got[0].2), (round2(a.x), 18.0));
    // 一次跳 10 公尺：被拒，改為重送一次伺服器上的位置
    a.position(a.x, 8.0, 0.0, false).await;
    sleep(TICK * 2).await;
    let got = move_tuples(&watcher.drain());
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].1, got[0].2), (round2(a.x), 18.0));
    // 離邊界很遠的越界座標同樣是被拒（不會被夾進場內）
    a.position(100.0, 18.0, 0.0, false).await;
    sleep(TICK * 2).await;
    let got = move_tuples(&watcher.drain());
    assert!(got.iter().all(|t| t.1 == round2(a.x)));
    // heading 正規化到 −π～π
    sleep(Duration::from_secs(1)).await;
    watcher.drain();
    a.position(a.x, 18.0, 7.0, true).await;
    sleep(TICK * 2).await;
    assert_eq!(move_tuples(&watcher.drain())[0].3, round2(7.0 - 2.0 * PI));
    // 殿內改用殿內的邊界：x 最大 7.4、z 最大 8.6
    let mut b = connect(&room).await;
    let mut hall_watcher = connect(&room).await;
    b.enter_hall().await;
    hall_watcher.enter_hall().await;
    sleep(Duration::from_secs(3)).await;
    hall_watcher.drain();
    b.position(9.0, 8.9, 0.0, false).await;
    sleep(TICK * 2).await;
    let got = move_tuples(&hall_watcher.drain());
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].1, got[0].2), (7.4, 8.6));
}

/// 本人收到的位置校正：只含自己短編號的 sync。
fn corrections(c: &mut Client) -> Vec<MoveTuple> {
    let n = c.n;
    c.drain()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::Sync { m } if m.len() == 1 && m[0].0 == n => Some(m[0]),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn stall_burst_is_accepted_but_teleports_and_wall_passes_are_corrected() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(TICK).await;
    watcher.drain();
    a.drain();
    // 網路卡 2 秒後訊息一次湧到：同一瞬間收到沿路的三個位置，總長 6 公尺（3 m/s）——全部採用
    sleep(Duration::from_secs(2)).await;
    for step in 1..=3 {
        a.position(a.x, a.z - 2.0 * f64::from(step), 0.0, step < 3)
            .await;
    }
    sleep(TICK * 2).await;
    assert_eq!(
        move_tuples(&watcher.drain()).last().map(|t| t.2),
        Some(round2(a.z - 6.0))
    );
    assert!(corrections(&mut a).is_empty());
    // 額度用完後立刻再跳 5 公尺：被拒，本人收到伺服器上的位置；不會因為等待而自動採用
    a.position(a.x, a.z - 1.0, 0.0, false).await;
    sleep(Duration::from_secs(5)).await;
    assert!(
        move_tuples(&watcher.drain())
            .iter()
            .all(|t| t.2 == round2(a.z - 6.0))
    );
    let got = corrections(&mut a);
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].1, got[0].2), (round2(a.x), round2(a.z - 6.0)));
    // 額度足夠但直線穿過香爐（中心 0,-1.5）：被拒並校正
    a.position(0.0, -3.5, 0.0, false).await;
    sleep(TICK * 2).await;
    assert_eq!(corrections(&mut a).len(), 1);
    assert!(
        move_tuples(&watcher.drain())
            .iter()
            .all(|t| t.2 == round2(a.z - 6.0))
    );
    // 連續被拒時，校正最多每 300 ms 一則
    sleep(Duration::from_millis(300)).await;
    for _ in 0..5 {
        a.position(0.0, -3.5, 0.0, false).await;
    }
    sleep(TICK * 2).await;
    assert_eq!(corrections(&mut a).len(), 1);
}

// ---- T4：動作 ----

#[tokio::test(start_paused = true)]
async fn actions_are_acked_idempotently_and_only_known_ones_broadcast() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    a.drain();
    b.drain();
    // 同一 reqId 兩次：兩次都收到同一個 ack，只廣播一次
    a.action("r1", "bow", true).await;
    a.action("r1", "bow", true).await;
    sleep(TICK).await;
    assert_eq!(
        acks(&a.drain()),
        [ack("r1", true, None), ack("r1", true, None)]
    );
    let seen = b.drain();
    assert_eq!(kinds(&seen), ["action"]);
    assert!(
        matches!(&seen[0], ServerMessage::Action { n, code, .. } if *n == a.n && world::ACTIONS[usize::from(*code)] == "bow")
    );
    // 未知動作與不支援的 data
    a.action("r2", "dance", true).await;
    a.action("r3", "bell", false).await;
    sleep(TICK).await;
    assert_eq!(
        acks(&a.drain()),
        [
            ack("r2", false, Some("unknown_action")),
            ack("r3", false, Some("unsupported_data"))
        ]
    );
    assert!(b.drain().is_empty());
    // 失敗的結果同樣被快取：重送不會變成成功
    a.action("r2", "bow", true).await;
    sleep(TICK).await;
    assert_eq!(acks(&a.drain()), [ack("r2", false, Some("unknown_action"))]);
    // 只快取最近 64 個：r1 被擠出後重送會重新執行並再廣播一次，最新的仍在快取內
    for i in 0..64 {
        a.action(&format!("f{i}"), "incense", true).await;
    }
    sleep(TICK).await;
    a.drain();
    b.drain();
    a.action("r1", "bow", true).await;
    sleep(TICK).await;
    assert_eq!(count(&b.drain(), "action"), 1);
    a.action("f63", "incense", true).await;
    sleep(TICK).await;
    assert!(b.drain().is_empty());
}

#[tokio::test(start_paused = true)]
async fn snapshots_only_contain_known_zones_and_allowlisted_actions() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    a.action("r1", &"x".repeat(32), true).await;
    sleep(TICK).await;
    let (out, mut rx) = mpsc::channel(64);
    join(&room, "觀察", AuthKind::Guest, out).await.unwrap();
    let ServerMessage::Welcome { players, .. } = rx.try_recv().unwrap() else {
        panic!()
    };
    assert!(players.iter().all(|p| p.action.is_none()));
    a.action("r2", "bell", true).await;
    sleep(TICK).await;
    let (out, mut rx) = mpsc::channel(64);
    join(&room, "觀察", AuthKind::Guest, out).await.unwrap();
    let ServerMessage::Welcome { players, .. } = rx.try_recv().unwrap() else {
        panic!()
    };
    for p in &players {
        assert!(world::zone(p.zone.as_deref().unwrap()).is_some());
        assert!(
            p.action
                .as_ref()
                .is_none_or(|a| world::ACTIONS.contains(&a.id.as_str()))
        );
    }
    assert!(players.iter().any(|p| p.action.is_some()));
}

#[tokio::test(start_paused = true)]
async fn chant_and_early_end_are_relayed_in_order_and_snapshot_keeps_the_end() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    a.enter_hall().await;
    b.enter_hall().await;
    sleep(TICK).await;
    a.drain();
    b.drain();
    // 誦經後提前起身：同場景的人依序收到 chant、chant_end（與一般動作相同的允許清單與確認）
    a.action("r1", "chant", true).await;
    a.action("r2", "chant_end", true).await;
    sleep(TICK).await;
    assert_eq!(
        acks(&a.drain()),
        [ack("r1", true, None), ack("r2", true, None)]
    );
    let ids: Vec<&str> = b
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::Action { code, .. } => Some(world::ACTIONS[usize::from(code)]),
            _ => None,
        })
        .collect();
    assert_eq!(ids, ["chant", "chant_end"]);
    // 之後才進房的人在快照裡看到的是起身，不會以為他還在誦經
    let (out, mut rx) = mpsc::channel(64);
    join(&room, "觀察", AuthKind::Guest, out).await.unwrap();
    let ServerMessage::Welcome { players, .. } = rx.try_recv().unwrap() else {
        panic!()
    };
    let me = players.iter().find(|p| p.id == a.who.id).unwrap();
    assert_eq!(me.action.as_ref().unwrap().id, "chant_end");
}

// ---- 伺服器端停止看門狗與斷線保留 ----

#[tokio::test(start_paused = true)]
async fn watchdog_stops_a_stale_mover_exactly_once() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    a.position(a.x + 0.1, a.z, 0.0, true).await;
    sleep(Duration::from_millis(900)).await;
    // 1 秒內仍是移動中
    let got = move_tuples(&b.drain());
    assert_eq!(
        got.iter().map(|t| t.4).collect::<Vec<_>>(),
        [Moving::Moving]
    );
    sleep(Duration::from_millis(400)).await;
    let got = move_tuples(&b.drain());
    assert_eq!(
        got.iter().map(|t| t.4).collect::<Vec<_>>(),
        [Moving::Stopped]
    );
    sleep(Duration::from_secs(5)).await;
    assert!(b.drain().is_empty());
}

#[tokio::test(start_paused = true)]
async fn disconnect_stops_player_once_and_hides_leave_until_grace_ends() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    a.position(a.x + 0.1, a.z, 0.0, true).await;
    sleep(TICK * 2).await;
    b.drain();
    a.disconnect().await;
    sleep(TICK * 2).await;
    let got = b.drain();
    assert_eq!(kinds(&got), ["moves"]);
    assert_eq!(move_tuples(&got)[0].4, Moving::Stopped);
    // 保留期間（29.5 秒）沒有 leave、位置不再更新；第 30 秒才廣播 leave
    a.position(a.x + 0.2, a.z, 0.0, true).await;
    sleep(Duration::from_millis(29_500)).await;
    assert!(b.drain().is_empty());
    sleep(Duration::from_millis(600)).await;
    let got = b.drain();
    assert!(
        matches!(&got[..], [ServerMessage::Leave { id }] if *id == a.who.id),
        "{got:?}"
    );
}

// ---- T5：背壓與慢速接收者 ----

#[tokio::test(start_paused = true)]
async fn slow_receiver_never_delays_others_and_is_closed_on_undroppable_overflow() {
    let room = spawn_room(RoomConfig::new(50));
    let mover = connect(&room).await;
    let mut fast = connect(&room).await;
    let mut slow = connect(&room).await; // 完全不讀取
    // 出生點只在 x 方向隨機、z 都相同，重抽 10 次仍可能和別人重疊；之後進房的 late 若疊到
    // mover 或 fast，每 tick 的分離會多送 moves。先把兩人移離出生的那一排（相距都超過 MIN_DIST），
    // 誰都不會被推動，收到幾則 moves 才是確定的。
    let mover_z = 11.7;
    mover.position(mover.x, mover_z, 0.0, false).await;
    fast.position(fast.x, 10.3, 0.0, false).await;
    sleep(TICK * 2).await;
    fast.drain();
    slow.drain();
    let mut batches = 0;
    // 錯開半個 tick，位置才不會和 tick 落在同一個瞬間而被合併
    sleep(TICK / 2).await;
    // 10 秒、每個 tick 都有 moves：慢速接收者的佇列長度永遠不超過上限 64，快的人每 tick 照收
    for i in 0..100 {
        let wiggle = f64::from(i % 2) * 0.02;
        mover.position(mover.x + wiggle, mover_z, 0.0, true).await;
        sleep(TICK).await;
        assert!(slow.rx.len() <= 64);
        batches += fast.drain().len();
    }
    assert!((99..=101).contains(&batches), "fast receiver got {batches}");
    assert_eq!(slow.rx.len(), 64, "queue is full, extra moves were dropped");
    // 不可丟棄的訊息（join）放不進去 → 慢速接收者，連線被中斷（送完佇列後 channel 關閉）
    let late = connect(&room).await;
    sleep(TICK).await;
    let mut backlog = 0;
    while slow.rx.try_recv().is_ok() {
        backlog += 1;
    }
    assert_eq!(backlog, 64);
    assert!(matches!(
        slow.rx.try_recv(),
        Err(mpsc::error::TryRecvError::Disconnected)
    ));
    // 房間與其他人不受影響：照常 tick，也沒有為此廣播 leave
    mover.position(mover.x + 0.3, mover_z, 0.0, true).await;
    sleep(TICK * 2).await;
    let got = fast.drain();
    assert_eq!(count(&got, "leave"), 0);
    assert_eq!(count(&got, "moves"), 1);
    drop(late);
}

#[tokio::test(start_paused = true)]
async fn dropped_moves_are_replaced_by_one_sync_when_the_queue_has_room() {
    let room = spawn_room(RoomConfig::new(50));
    let mover = connect(&room).await;
    let still = connect(&room).await;
    let mut slow = connect_with(&room, 4).await;
    still.position(still.x, 11.7, 0.0, false).await;
    slow.position(slow.x, 10.3, 0.0, false).await;
    sleep(TICK * 2).await;
    slow.drain();
    // 佇列只有 4 格：8 個 tick 的 moves 前 4 則入列，其餘被丟棄
    let mut last = (0.0, 0.0);
    sleep(TICK / 2).await;
    for i in 0..8 {
        last = (mover.x + 0.01 * f64::from(i + 1), mover.z);
        mover.position(last.0, last.1, 0.0, true).await;
        sleep(TICK).await;
    }
    mover.position(last.0, last.1, 0.0, false).await;
    // 仍然滿的時候不會多出訊息（sync 也被丟棄，下個 tick 再試）
    sleep(TICK * 3).await;
    assert_eq!(slow.rx.len(), 4);
    assert_eq!(count(&slow.drain(), "moves"), 4);
    // 佇列有空間後的第一個 tick：取代該 tick 的 moves，送一則 sync，內容是場景內所有其他玩家
    sleep(TICK * 2).await;
    let got = slow.drain();
    assert_eq!(kinds(&got), ["sync"]);
    let ServerMessage::Sync { m } = &got[0] else {
        panic!()
    };
    assert_eq!(m.len(), 2);
    let moved = m.iter().find(|t| t.0 == mover.n).unwrap();
    assert_eq!((moved.1, moved.2), (round2(last.0), round2(last.1)));
    assert_eq!(moved.4, Moving::Stopped);
    assert!(m.iter().any(|t| t.0 == still.n));
    // 成功之後恢復增量的 moves，不再重送 sync
    sleep(TICK * 3).await;
    assert!(slow.drain().is_empty());
    mover.position(last.0 + 0.05, last.1, 0.0, true).await;
    sleep(TICK * 2).await;
    assert_eq!(kinds(&slow.drain()), ["moves"]);
}

// ---- 衣裝 ----

fn outfit_of(messages: &[ServerMessage]) -> Vec<(String, u8)> {
    messages
        .iter()
        .filter_map(|m| match m {
            ServerMessage::Outfit { id, outfit } => Some((id.clone(), *outfit)),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn outfit_change_is_stored_and_broadcast_to_everyone_across_zones() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    b.enter_hall().await;
    sleep(TICK).await;
    a.drain();
    a.outfit(3).await;
    sleep(TICK).await;
    let want = vec![(a.who.id.clone(), 3)];
    assert_eq!(outfit_of(&a.drain()), want, "the sender gets the echo");
    assert_eq!(outfit_of(&b.drain()), want, "other zones too");
    // 與目前相同：不廣播
    a.outfit(3).await;
    sleep(TICK).await;
    assert!(outfit_of(&a.drain()).is_empty());
    assert!(outfit_of(&b.drain()).is_empty());
    // 之後加入的人在 welcome 與 join 都看得到
    let (out, mut rx) = mpsc::channel(64);
    let who = join_with(&room, "新", 5, out).await.unwrap();
    let first = rx.try_recv().unwrap();
    let ServerMessage::Welcome { players, .. } = &first else {
        panic!("welcome first")
    };
    assert_eq!(players.iter().find(|p| p.id == a.who.id).unwrap().outfit, 3);
    assert_eq!(players.iter().find(|p| p.id == who.id).unwrap().outfit, 5);
    sleep(TICK).await;
    let joins: Vec<_> = a
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::Join { player } => Some((player.id, player.outfit)),
            _ => None,
        })
        .collect();
    assert_eq!(joins, vec![(who.id, 5)]);
}

#[tokio::test(start_paused = true)]
async fn resume_keeps_the_outfit_and_a_different_hello_outfit_wins_and_is_announced() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    a.outfit(4).await;
    sleep(TICK).await;
    b.drain();
    a.disconnect().await;
    sleep(Duration::from_secs(2)).await;
    // 沒帶衣裝：保留 4，其他人不會收到任何衣裝訊息
    let a2 = resume(&room, &a.token).await.unwrap();
    assert_eq!(a2.outfit, 4);
    sleep(TICK).await;
    assert!(outfit_of(&b.drain()).is_empty());
    // 帶相同衣裝：不廣播
    a2.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    let a3 = resume_with(&room, &a2.token, Some(4)).await.unwrap();
    assert_eq!(a3.outfit, 4);
    sleep(TICK).await;
    assert!(outfit_of(&b.drain()).is_empty());
    // 帶不同的有效衣裝：以 hello 為準，welcome 已含新值，其他人收到廣播
    a3.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    let a4 = resume_with(&room, &a3.token, Some(1)).await.unwrap();
    assert_eq!(a4.outfit, 1);
    sleep(TICK).await;
    assert_eq!(outfit_of(&b.drain()), vec![(a.who.id.clone(), 1)]);
}

// ---- 功德 ----

fn merit_of(messages: &[ServerMessage]) -> Vec<(String, u32)> {
    messages
        .iter()
        .filter_map(|m| match m {
            ServerMessage::Merit { id, merit } => Some((id.clone(), *merit)),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn merit_change_is_stored_and_broadcast_to_everyone_across_zones() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    b.enter_hall().await;
    sleep(TICK).await;
    a.drain();
    a.merit(7).await;
    sleep(TICK).await;
    let want = vec![(a.who.id.clone(), 7)];
    assert_eq!(merit_of(&a.drain()), want, "the sender gets the echo");
    assert_eq!(merit_of(&b.drain()), want, "other zones too");
    // 與目前相同：不廣播
    a.merit(7).await;
    sleep(TICK).await;
    assert!(merit_of(&a.drain()).is_empty());
    assert!(merit_of(&b.drain()).is_empty());
    // hello 帶 7：welcome 快照不帶功德（全是 0），welcome 之後補送 merit；其他人收到的 join 廣播帶 7
    let (out, mut rx) = mpsc::channel(64);
    let who = join_with_merit(&room, "新", 7, out).await.unwrap();
    let ServerMessage::Welcome { players, .. } = rx.try_recv().unwrap() else {
        panic!("welcome first")
    };
    assert!(
        players.iter().all(|p| p.merit == 0),
        "welcome carries no merit"
    );
    // welcome 之後逐人補送 merit > 0 的玩家（含自己）；merit 0 的不送
    let follow: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    let mut got = merit_of(&follow);
    got.sort();
    let mut want = vec![(a.who.id.clone(), 7), (who.id.clone(), 7)];
    want.sort();
    assert_eq!(got, want);
    sleep(TICK).await;
    let joins: Vec<_> = a
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            ServerMessage::Join { player } => Some((player.id, player.merit)),
            _ => None,
        })
        .collect();
    assert_eq!(joins, vec![(who.id, 7)]);
}

#[tokio::test(start_paused = true)]
async fn welcome_follow_ups_skip_players_without_merit() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    a.merit(3).await;
    let _b = connect(&room).await;
    sleep(TICK).await;
    let (out, mut rx) = mpsc::channel(64);
    join_with_merit(&room, "零", 0, out).await.unwrap();
    rx.try_recv().unwrap();
    let follow: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert_eq!(merit_of(&follow), vec![(a.who.id.clone(), 3)]);
}

#[tokio::test(start_paused = true)]
async fn resume_keeps_the_merit_and_a_different_hello_merit_wins_and_is_announced() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    a.merit(40).await;
    sleep(TICK).await;
    b.drain();
    a.disconnect().await;
    sleep(Duration::from_secs(2)).await;
    // 沒帶功德：保留 40，其他人不會收到任何功德訊息
    let a2 = resume_merit(&room, &a.token, None).await.unwrap();
    let mut a2 = a2;
    assert_eq!(merit_of(&a2.drain()), vec![(a.who.id.clone(), 40)]);
    sleep(TICK).await;
    assert!(merit_of(&b.drain()).is_empty());
    // 帶相同值：不廣播
    a2.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    let a3 = resume_merit(&room, &a2.token, Some(40)).await.unwrap();
    let mut a3 = a3;
    assert_eq!(merit_of(&a3.drain()), vec![(a.who.id.clone(), 40)]);
    sleep(TICK).await;
    assert!(merit_of(&b.drain()).is_empty());
    // 帶不同的值：以 hello 為準，welcome 之後補送的 merit 是新值，其他人收到廣播
    a3.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    let a4 = resume_merit(&room, &a3.token, Some(55)).await.unwrap();
    let mut a4 = a4;
    assert_eq!(merit_of(&a4.drain()), vec![(a.who.id.clone(), 55)]);
    sleep(TICK).await;
    assert_eq!(merit_of(&b.drain()), vec![(a.who.id.clone(), 55)]);
}

#[tokio::test(start_paused = true)]
async fn resume_with_a_different_name_and_outfit_broadcasts_name_then_outfit() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    a.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    let a2 = resume_full(&room, &a.token, "新名字", AuthKind::Guest, Some(3))
        .await
        .unwrap();
    sleep(TICK).await;
    // v4 有改名訊息：不重送 join，name 與 outfit 各一則
    let got = b.drain();
    assert_eq!(names(&got), [(a.who.id.clone(), "新名字".to_string())]);
    assert_eq!(outfit_of(&got), vec![(a.who.id.clone(), 3)]);
    assert_eq!(got.len(), 2);
    // 名字相同：不重送
    a2.disconnect().await;
    sleep(Duration::from_secs(1)).await;
    resume_as(&room, &a2.token, "新名字", AuthKind::Guest)
        .await
        .unwrap();
    sleep(TICK).await;
    assert!(b.drain().is_empty());
}

// ---- T6：斷線恢復 ----

#[tokio::test(start_paused = true)]
async fn resume_restores_identity_zone_and_position_without_leave_or_join() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    a.enter_hall().await;
    a.position(0.4, 7.0, 1.0, false).await;
    sleep(TICK * 2).await;
    b.drain();
    a.disconnect().await;
    sleep(Duration::from_secs(5)).await;
    let a2 = resume(&room, &a.token).await.unwrap();
    assert_eq!(a2.who.id, a.who.id);
    assert_eq!(
        (a2.n, a2.zone.as_str(), a2.x, a2.z),
        (a.n, "hall", 0.4, 7.0)
    );
    assert_ne!(a2.token, a.token, "the token is rotated");
    sleep(Duration::from_secs(40)).await;
    assert!(
        b.drain().is_empty(),
        "no leave, no join, no position change"
    );
    // 恢復後舊 token 不能再用；新 token 可用一次
    assert!(resume(&room, &a.token).await.is_none());
    let a3 = resume(&room, &a2.token).await.unwrap();
    assert_eq!(a3.who.id, a.who.id);
    assert!(resume(&room, &a2.token).await.is_none());
}

#[tokio::test(start_paused = true)]
async fn resume_fails_after_grace_and_the_player_is_gone() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    a.disconnect().await;
    sleep(Duration::from_secs(31)).await;
    assert_eq!(
        kinds(&b.drain()),
        ["leave"],
        "leave is broadcast when the grace period ends"
    );
    assert!(resume(&room, &a.token).await.is_none());
    // 不存在的 token、格式錯誤的 token 一律失敗
    for token in ["", "garbage", "1.00000000000000000000000000000000"] {
        assert!(resume(&room, token).await.is_none());
    }
    let (out, _rx) = mpsc::channel(64);
    let fresh = join(&room, "新", AuthKind::Guest, out).await.unwrap();
    assert_ne!(fresh.id, a.who.id);
}

#[tokio::test(start_paused = true)]
async fn resume_replaces_a_still_connected_old_connection() {
    let room = spawn_room(RoomConfig::new(50));
    let mut old = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    let new = resume(&room, &old.token).await.unwrap();
    assert_eq!(new.who.id, old.who.id);
    // 舊連線：送完佇列後 channel 關閉（session 以 1013 關閉）
    old.drain();
    assert!(matches!(
        old.rx.try_recv(),
        Err(mpsc::error::TryRecvError::Disconnected)
    ));
    // 舊連線的後續指令（位置、Disconnect）一律忽略，玩家不會因此進入保留期
    old.position(old.x + 0.1, old.z, 0.0, true).await;
    old.disconnect().await;
    sleep(Duration::from_secs(40)).await;
    assert!(b.drain().is_empty());
    drop(new);
}

#[tokio::test(start_paused = true)]
async fn resume_tokens_are_random_and_unrelated_to_player_ids() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let b = connect(&room).await;
    for c in [&a, &b] {
        let (room_no, secret) = c.token.split_once('.').unwrap();
        assert_eq!(room_no, "1");
        assert_eq!(secret.len(), 32, "128 bits as hex");
        assert!(secret.chars().all(|ch| ch.is_ascii_hexdigit()));
        let id_secret = c.who.id.strip_prefix("p-").unwrap();
        assert_ne!(secret, id_secret);
        assert!(!c.token.contains(id_secret));
        assert!(c.token.len() <= crate::protocol::MAX_RESUME_TOKEN_BYTES);
    }
    assert_ne!(a.token, b.token);
}

// ---- T3 既有行為 ----

#[tokio::test(start_paused = true)]
async fn empty_room_stops_after_sixty_seconds() {
    let (tx, rx) = mpsc::channel(8);
    let task = tokio::spawn(run_room(1, RoomConfig::new(50), rx, Default::default()));
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_secs(59)).await;
    tokio::task::yield_now().await;
    assert!(!tx.is_closed());
    tokio::time::advance(Duration::from_secs(1)).await;
    task.await.unwrap();
    assert!(tx.is_closed());
}

#[tokio::test(start_paused = true)]
async fn capacity_is_held_during_grace_and_released_after() {
    let (tx, rx) = mpsc::channel(8);
    tokio::spawn(run_room(1, RoomConfig::new(1), rx, Default::default()));
    let one = connect(&tx).await;
    let (out, _inbox) = mpsc::channel(64);
    assert!(join(&tx, "full", AuthKind::Guest, out).await.is_none());
    one.disconnect().await;
    sleep(Duration::from_secs(29)).await;
    let (out, _inbox) = mpsc::channel(64);
    assert!(
        join(&tx, "still full", AuthKind::Guest, out)
            .await
            .is_none()
    );
    sleep(Duration::from_secs(2)).await;
    let (out, _inbox) = mpsc::channel(64);
    assert!(join(&tx, "free", AuthKind::Guest, out).await.is_some());
}

#[tokio::test(start_paused = true)]
async fn idle_deadline_restarts_when_the_last_player_leaves() {
    let (tx, rx) = mpsc::channel(8);
    let task = tokio::spawn(run_room(1, RoomConfig::new(1), rx, Default::default()));
    let one = connect(&tx).await;
    sleep(Duration::from_secs(61)).await;
    assert!(!tx.is_closed(), "a connected player keeps the room open");
    one.disconnect().await;
    // 保留期（30 秒）內房間不算空；期滿後才開始 60 秒的閒置計時
    sleep(Duration::from_secs(31 + 57)).await;
    assert!(!tx.is_closed());
    sleep(Duration::from_secs(5)).await;
    task.await.unwrap();
    assert!(tx.is_closed());
}

// ---- 協定版本 4：改名與 welcome.auth ----

fn names(messages: &[ServerMessage]) -> Vec<(String, String)> {
    messages
        .iter()
        .filter_map(|m| match m {
            ServerMessage::Name { id, name } => Some((id.clone(), name.clone())),
            _ => None,
        })
        .collect()
}
async fn rename(c: &Client, name: &str) {
    let command = RoomCommand::Rename {
        who: c.who.clone(),
        name: name.into(),
    };
    c.room.send(command).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn rename_reaches_everyone_in_every_zone_once_and_later_snapshots_follow() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut hall = connect(&room).await;
    hall.enter_hall().await;
    let mut yard = connect(&room).await;
    sleep(TICK).await;
    a.drain();
    hall.drain();
    rename(&a, "新名字").await;
    rename(&a, "新名字").await; // 同名：不再廣播
    sleep(TICK).await;
    let expected = vec![(a.who.id.clone(), "新名字".to_string())];
    for c in [&mut a, &mut hall, &mut yard] {
        assert_eq!(names(&c.drain()), expected);
    }
    // 之後加入的人在 welcome 看到新名字，原本的人收到的 join 也是
    let (out, mut rx) = mpsc::channel(64);
    join(&room, "後來", AuthKind::Guest, out).await.unwrap();
    let ServerMessage::Welcome { players, auth, .. } = rx.try_recv().unwrap() else {
        panic!("welcome");
    };
    assert_eq!(auth, AuthKind::Guest);
    let me = players.iter().find(|p| p.id == a.who.id).unwrap();
    assert_eq!(me.name, "新名字");
}

#[tokio::test(start_paused = true)]
async fn resume_adopts_a_new_name_broadcasts_it_and_reports_the_new_auth() {
    let room = spawn_room(RoomConfig::new(50));
    let (out, rx) = mpsc::channel(64);
    let who = join(&room, "測試", AuthKind::Google, out).await.unwrap();
    let mut first = rx;
    let ServerMessage::Welcome {
        auth, resume_token, ..
    } = first.try_recv().unwrap()
    else {
        panic!("welcome");
    };
    assert_eq!(auth, AuthKind::Google);
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    room.send(RoomCommand::Disconnect(who.clone()))
        .await
        .unwrap();
    // 同名恢復不廣播；名字不同則採用並廣播（含本人）
    let same = resume_as(&room, &resume_token, "測試", AuthKind::Guest)
        .await
        .unwrap();
    sleep(TICK).await;
    assert!(names(&b.drain()).is_empty());
    same.disconnect().await;
    let (out, mut rx) = mpsc::channel(64);
    let (reply, received) = oneshot::channel();
    room.send(RoomCommand::Resume {
        token: same.token.clone(),
        name: "改過".into(),
        auth: AuthKind::Line,
        outfit: None,
        merit: None,
        outbound: out,
        reply,
    })
    .await
    .unwrap();
    assert_eq!(received.await.unwrap().unwrap().id, who.id);
    let ServerMessage::Welcome { auth, players, .. } = rx.try_recv().unwrap() else {
        panic!("welcome");
    };
    assert_eq!(auth, AuthKind::Line);
    assert_eq!(
        players.iter().find(|p| p.id == who.id).unwrap().name,
        "改過"
    );
    sleep(TICK).await;
    let expected = vec![(who.id.clone(), "改過".to_string())];
    assert_eq!(
        names(&std::iter::from_fn(|| rx.try_recv().ok()).collect::<Vec<_>>()),
        expected
    );
    assert_eq!(names(&b.drain()), expected);
}

/// 斷線恢復帶新名字與 `rename` 共用同一份每位玩家的改名額度：反覆恢復不能繞過頻率限制。
#[tokio::test(start_paused = true)]
async fn resume_renames_share_the_per_player_rename_budget() {
    let room = spawn_room(RoomConfig::new(50));
    let a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(TICK).await;
    b.drain();
    let id = a.who.id.clone();
    // 額度 2：第一次 rename、第二次以恢復改名都生效；第三次（恢復）額度用完 → 保留舊名、不廣播
    rename(&a, "一").await;
    a.disconnect().await;
    let a2 = resume_as(&room, &a.token, "二", AuthKind::Guest)
        .await
        .unwrap();
    a2.disconnect().await;
    let (out, mut rx) = mpsc::channel(64);
    let (reply, received) = oneshot::channel();
    room.send(RoomCommand::Resume {
        token: a2.token.clone(),
        name: "三".into(),
        auth: AuthKind::Guest,
        outfit: None,
        merit: None,
        outbound: out,
        reply,
    })
    .await
    .unwrap();
    let who = received.await.unwrap().unwrap();
    let ServerMessage::Welcome {
        players,
        resume_token,
        ..
    } = rx.try_recv().unwrap()
    else {
        panic!("welcome");
    };
    assert_eq!(
        players.iter().find(|p| p.id == id).unwrap().name,
        "二",
        "over budget: the old name stays and the snapshot says so"
    );
    sleep(TICK).await;
    assert_eq!(
        names(&b.drain()),
        [
            (id.clone(), "一".to_string()),
            (id.clone(), "二".to_string())
        ]
    );
    assert!(names(&std::iter::from_fn(|| rx.try_recv().ok()).collect::<Vec<_>>()).is_empty());
    // rename 也被同一份額度擋下
    let a3 = Client {
        room: room.clone(),
        who,
        rx,
        n: a.n,
        token: resume_token,
        zone: a.zone.clone(),
        outfit: a.outfit,
        x: a.x,
        z: a.z,
    };
    rename(&a3, "四").await;
    sleep(TICK).await;
    assert!(names(&b.drain()).is_empty());
    // 約 2 秒後回復一次額度
    sleep(Duration::from_millis(2100)).await;
    rename(&a3, "五").await;
    sleep(TICK).await;
    assert_eq!(names(&b.drain()), [(id.clone(), "五".to_string())]);
}

// ---- 玩家碰撞（Task 2） ----

#[tokio::test(start_paused = true)]
async fn walking_into_a_standing_player_pushes_them_and_slows_the_walker() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    watcher.position(0.0, 6.0, 0.0, false).await;
    b.position(0.0, 8.0, 0.0, false).await;
    a.position(-1.0, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();
    watcher.drain();

    // A 朝 B (x 方向) 走向 (-0.2, 8.0)，試圖與 B 重疊 (0.2 < 0.6)
    a.position(-0.2, 8.0, 0.0, true).await;
    sleep(TICK * 2).await;

    let moves = move_tuples(&watcher.drain());
    let a_move = moves.iter().find(|m| m.0 == a.n).copied();
    let b_move = moves.iter().find(|m| m.0 == b.n).copied();

    assert!(a_move.is_some(), "A 應該有移動");
    assert!(b_move.is_some(), "B 應該被推動");
    let a_pos = a_move.unwrap();
    let b_pos = b_move.unwrap();

    assert!(b_pos.1 > 0.0, "B 的 x 應被推往前，實際為 {}", b_pos.1);
    assert!(a_pos.1 < -0.2, "A 的 x 應被推回，實際為 {}", a_pos.1);
    let dist = (b_pos.1 - a_pos.1).hypot(b_pos.2 - a_pos.2);
    assert!(
        dist >= 0.6 - 0.15 - 1e-4,
        "兩人距離應 >= 0.45，實際為 {dist}"
    );
}

#[tokio::test(start_paused = true)]
async fn pushed_player_receives_a_sync_and_appears_in_moves() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    watcher.position(0.0, 6.0, 0.0, false).await;
    b.position(0.0, 8.0, 0.0, false).await;
    a.position(-1.0, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();
    watcher.drain();

    a.position(-0.1, 8.0, 0.0, true).await;
    sleep(TICK * 2).await;

    let b_syncs = corrections(&mut b);
    assert!(!b_syncs.is_empty(), "B 被推動時應收到 sync 校正");
    assert!(b_syncs[0].1 > 0.0, "B 的 sync x 應大於 0.0");

    let w_moves = move_tuples(&watcher.drain());
    assert!(
        w_moves.iter().any(|m| m.0 == b.n),
        "watcher 的 moves 應包含被推動的 B"
    );
}

#[test]
fn collision_corrections_coalesce_and_flush_after_the_last_push() {
    let now = Instant::now();
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let (a_tx, mut a_rx) = mpsc::channel(16);
    let (b_tx, mut b_rx) = mpsc::channel(16);
    let a = room
        .join("A".into(), AuthKind::Guest, 0, 0, a_tx, now)
        .unwrap();
    let b = room
        .join("B".into(), AuthKind::Guest, 0, 0, b_tx, now)
        .unwrap();
    for (who, x) in [(&a, -1.0), (&b, 0.0)] {
        let p = room.live(who).unwrap();
        (p.x, p.z) = (x, 8.0);
        p.trail = [(x, 8.0); 4];
    }
    for rx in [&mut a_rx, &mut b_rx] {
        assert_eq!(
            kinds(&std::iter::from_fn(|| rx.try_recv().ok()).collect::<Vec<_>>()),
            ["welcome", "titles"]
        );
    }

    room.position(&a, -0.2, 8.0, 0.0, true, now);
    for (who, rx) in [(&a, &mut a_rx), (&b, &mut b_rx)] {
        assert!(matches!(
            rx.try_recv().unwrap(),
            ServerMessage::Sync { m } if m == [tuple(room.live(who).unwrap())]
        ));
    }
    let first_push_x = room.live(&b).unwrap().x;
    let second = now + Duration::from_millis(100);
    room.position(&a, 0.0, 8.0, 0.0, false, second);
    let last_push_x = room.live(&b).unwrap().x;
    assert!(last_push_x > first_push_x);

    room.tick(second);
    room.tick(now + CORRECTION_GAP - Duration::from_millis(1));
    for rx in [&mut a_rx, &mut b_rx] {
        assert!(std::iter::from_fn(|| rx.try_recv().ok()).all(|m| kind(&m) != "sync"));
    }

    room.tick(now + CORRECTION_GAP);
    assert_eq!(room.live(&b).unwrap().x, last_push_x);
    for (who, rx) in [(&a, &mut a_rx), (&b, &mut b_rx)] {
        assert!(matches!(
            rx.try_recv().unwrap(),
            ServerMessage::Sync { m } if m == [tuple(room.live(who).unwrap())]
        ));
    }
    room.tick(now + CORRECTION_GAP * 2);
    for rx in [&mut a_rx, &mut b_rx] {
        assert!(std::iter::from_fn(|| rx.try_recv().ok()).all(|m| kind(&m) != "sync"));
    }
}

/// 單人房：玩家站在庭院 (0, 8)。
/// `n` 位玩家站在庭院，各自相隔 1 公尺。
fn bell_crew(now: Instant, n: usize) -> (Room, Vec<Who>, Vec<mpsc::Receiver<ServerMessage>>) {
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let (mut who, mut rxs) = (Vec::new(), Vec::new());
    for i in 0..n {
        let (tx, rx) = mpsc::channel(64);
        let w = room
            .join(format!("P{i}"), AuthKind::Guest, 0, 0, tx, now)
            .unwrap();
        let p = room.live(&w).unwrap();
        (p.x, p.z) = (i as f64 - 1.0, 8.0);
        p.trail = [(p.x, 8.0); 4];
        who.push(w);
        rxs.push(rx);
    }
    (room, who, rxs)
}

#[test]
fn bell_joiner_snapshot_carries_the_ring_start() {
    let now = Instant::now();
    let ms = Duration::from_millis;
    let (mut room, w, _rx) = bell_crew(now, 2);
    room.action(&w[0], "r1".into(), "bell".into(), Some(0.), now);
    let opener = room
        .live(&w[0])
        .unwrap()
        .action
        .as_ref()
        .unwrap()
        .started_at;
    room.action(&w[1], "r1".into(), "bell".into(), Some(0.), now + ms(500));
    // 開啟者之後改做別的動作：快照裡加入者的 startedAt 仍是這一聲的開啟時刻，不是自己的 +500 ms
    room.action(&w[0], "r2".into(), "bow".into(), Some(0.), now + ms(4000));
    let joiner = room
        .live(&w[1])
        .unwrap()
        .action
        .as_ref()
        .unwrap()
        .started_at;
    assert!(
        // 測試的 Instant 是虛擬的、now_ms() 是真實時鐘（兩次呼叫幾乎同時）：對齊 t0 就是比真實時間早 500 ms
        (opener - joiner - 500.0).abs() < 50.0,
        "joiner {joiner} opener {opener}"
    );
}

#[test]
fn bell_outside_the_window_opens_its_own_ring() {
    let now = Instant::now();
    let ms = Duration::from_millis;
    let (mut room, w, _rx) = bell_crew(now, 2);
    room.action(&w[0], "r1".into(), "bell".into(), Some(0.), now);
    room.action(&w[1], "r1".into(), "bell".into(), Some(0.), now + ms(900));
    assert_eq!(room.bell_open, Some(now + ms(900)));
}

#[test]
fn later_joiners_align_to_the_opener_not_to_earlier_joiners() {
    let now = Instant::now();
    let ms = Duration::from_millis;
    let (mut room, w, _rx) = bell_crew(now, 4);
    room.action(&w[0], "r1".into(), "bell".into(), Some(0.), now);
    room.action(&w[1], "r1".into(), "bell".into(), Some(0.), now + ms(300));
    room.action(&w[2], "r1".into(), "bell".into(), Some(0.), now + ms(600));
    assert_eq!(room.bell_open, Some(now));
    // 與開啟者相差 1200 ms（雖然只比上一位加入者晚 600 ms）：另開一聲
    room.action(&w[3], "r1".into(), "bell".into(), Some(0.), now + ms(1200));
    assert_eq!(room.bell_open, Some(now + ms(1200)));
}

#[test]
fn bell_sent_from_the_hall_does_not_touch_the_courtyard_ring() {
    let now = Instant::now();
    let ms = Duration::from_millis;
    let (mut room, w, _rx) = bell_crew(now, 3);
    let p = room.live(&w[2]).unwrap();
    (p.x, p.z) = (0.0, -4.65);
    room.switch_zone(&w[2], "hall", now);
    assert_eq!(room.live(&w[2]).unwrap().zone.id, "hall");

    room.action(&w[0], "r1".into(), "bell".into(), Some(0.), now);
    // 殿內的 bell 照常接受，但不另開一聲
    room.action(&w[2], "r1".into(), "bell".into(), Some(0.), now + ms(800));
    assert_eq!(
        room.live(&w[2]).unwrap().action.as_ref().unwrap().id,
        "bell"
    );
    assert_eq!(room.bell_open, Some(now));
    // 若殿內那一聲算數，這一位會加入它（相差 200 ms）；實際上與開啟者相差 1000 ms，另開一聲
    room.action(&w[1], "r1".into(), "bell".into(), Some(0.), now + ms(1000));
    assert_eq!(room.bell_open, Some(now + ms(1000)));
}

#[test]
fn pushed_player_whose_own_position_is_accepted_gets_no_stale_sync() {
    let now = Instant::now();
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let (a_tx, mut a_rx) = mpsc::channel(32);
    let (b_tx, mut b_rx) = mpsc::channel(32);
    let a = room
        .join("A".into(), AuthKind::Guest, 0, 0, a_tx, now)
        .unwrap();
    let b = room
        .join("B".into(), AuthKind::Guest, 0, 0, b_tx, now)
        .unwrap();
    for (who, x) in [(&a, -1.0), (&b, 0.0)] {
        let p = room.live(who).unwrap();
        (p.x, p.z) = (x, 8.0);
        p.trail = [(x, 8.0); 4];
    }
    a_rx.try_recv().unwrap();
    b_rx.try_recv().unwrap();

    room.position(&a, -0.2, 8.0, 0.0, true, now);
    let ms = Duration::from_millis;
    room.position(&a, 0.0, 8.0, 0.0, false, now + ms(100));
    let pushed_x = room.live(&b).unwrap().x;
    assert!(room.live(&b).unwrap().correction_pending);
    while b_rx.try_recv().is_ok() {}

    // B 自己的下一個位置被接受（離開 A 遠一點，不需校正）
    room.position(&b, pushed_x + 0.8, 8.0, 0.0, true, now + ms(150));
    assert!(!room.live(&b).unwrap().correction_pending);
    while a_rx.try_recv().is_ok() {}

    room.tick(now + CORRECTION_GAP);
    room.tick(now + CORRECTION_GAP * 2);
    assert!(std::iter::from_fn(|| b_rx.try_recv().ok()).all(|m| kind(&m) != "sync"));
}

#[tokio::test(start_paused = true)]
async fn bowing_player_can_be_pushed() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    watcher.position(0.0, 6.0, 0.0, false).await;
    b.position(0.0, 8.0, 0.0, false).await;
    a.position(-1.0, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();
    watcher.drain();

    b.action("req-1", "bow", true).await;
    sleep(TICK).await;
    b.drain();
    a.drain();
    watcher.drain();

    a.position(-0.1, 8.0, 0.0, true).await;
    sleep(TICK * 2).await;

    let b_syncs = corrections(&mut b);
    assert!(!b_syncs.is_empty(), "合十中的 B 可以被推動並收到 sync");
    let w_moves = move_tuples(&watcher.drain());
    assert!(
        w_moves.iter().any(|m| m.0 == b.n),
        "合十中的 B 應被推動出現在 moves 中"
    );
}

#[tokio::test(start_paused = true)]
async fn player_is_not_pushed_through_an_obstacle() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    let mut watcher = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    // B 站在香爐右側 (1.2, 1.5)，背靠香爐障礙物 (邊界在 1.15)
    // A 站在 (2.2, 1.5)
    b.position(1.2, 1.5, 0.0, false).await;
    a.position(2.2, 1.5, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();
    watcher.drain();

    // A 朝 -x 走向 B (1.4, 1.5)，推動 B 向 -x
    a.position(1.4, 1.5, 0.0, true).await;
    sleep(TICK).await;

    let w_moves = move_tuples(&watcher.drain());
    if let Some(b_move) = w_moves.iter().find(|m| m.0 == b.n) {
        assert!(
            world::COURTYARD.is_valid(b_move.1, b_move.2),
            "B 不能被推入障礙物"
        );
    }
    for s in corrections(&mut b) {
        assert!(
            world::COURTYARD.is_valid(s.1, s.2),
            "B 的 sync 不能在障礙物內"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn moving_into_a_spot_the_other_player_left_200ms_ago_is_not_corrected() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    let p0 = (0.0, 8.0);
    b.position(p0.0, p0.1, 0.0, false).await;
    a.position(-1.5, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();

    // B 走開到 (1.0, 8.0)
    b.position(1.0, 8.0, 0.0, true).await;
    sleep(TICK * 2 + Duration::from_millis(10)).await;
    a.drain();
    b.drain();

    // A 走到 B 原本的位置 p0
    a.position(p0.0, p0.1, 0.0, false).await;
    sleep(TICK * 2).await;

    let a_syncs = corrections(&mut a);
    assert!(
        a_syncs.is_empty(),
        "A 走到 B 200ms 前離開的位置不應被糾正，收到: {a_syncs:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn riders_knocked_and_grace_players_do_not_collide() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let b = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    b.position(0.0, 8.0, 0.0, false).await;
    a.position(-1.0, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;

    // B 斷線進入保留期
    b.disconnect().await;
    sleep(TICK).await;
    a.drain();

    // A 走到 B 的位置 (0.0, 8.0)
    a.position(0.0, 8.0, 0.0, false).await;
    sleep(TICK).await;

    let a_syncs = corrections(&mut a);
    assert!(
        a_syncs.is_empty(),
        "A 走入斷線保留玩家的位置不應發生玩家碰撞糾正"
    );
}

#[tokio::test(start_paused = true)]
async fn two_players_pressing_against_each_other_get_at_most_one_sync_per_correction_gap() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    b.position(0.2, 8.0, 0.0, false).await;
    a.position(-0.2, 8.0, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();

    let mut a_sync_count = 0;
    for _ in 0..20 {
        a.position(0.1, 8.0, 0.0, true).await;
        b.position(-0.1, 8.0, 0.0, true).await;
        sleep(Duration::from_millis(50)).await;
        a_sync_count += corrections(&mut a).len();
    }

    assert!(
        a_sync_count <= 5,
        "1 秒內 sync 次數應受 CORRECTION_GAP 節流限制，實際收到 {a_sync_count} 次"
    );
    assert!(a_sync_count >= 1, "互相推擠應至少收到 1 次 sync");
}

// ---- 玩家碰撞：每 tick 分離與殿門範圍（Task 3） ----

#[tokio::test(start_paused = true)]
async fn players_spawned_on_the_same_point_drift_apart() {
    let room = spawn_room(RoomConfig::new(50));
    let mut watcher = connect(&room).await;
    watcher.enter_hall().await;
    sleep(Duration::from_secs(2)).await;
    watcher.position(2.0, 7.4, 0.0, false).await;
    sleep(TICK * 2).await;
    watcher.drain();

    // A 與 B 走到門口，同時送出 zone("hall") 進殿，伺服器進殿落點都在 (0.0, 7.4)
    let a = connect(&room).await;
    let b = connect(&room).await;
    a.walk_to_door().await;
    b.walk_to_door().await;
    a.zone("hall").await;
    b.zone("hall").await;
    watcher.drain();

    let mut last_a = (0.0, 7.4);
    let mut last_b = (0.0, 7.4);
    let mut ticks = 0;
    for _ in 0..10 {
        sleep(TICK).await;
        ticks += 1;
        let moves = move_tuples(&watcher.drain());
        if let Some(m) = moves.iter().find(|m| m.0 == a.n) {
            let step = (m.1 - last_a.0).hypot(m.2 - last_a.1);
            assert!(
                step <= crate::collide::SEPARATE_PER_TICK + 1e-4,
                "A 每個 tick 位移應 <= 0.1，實際為 {step}"
            );
            last_a = (m.1, m.2);
        }
        if let Some(m) = moves.iter().find(|m| m.0 == b.n) {
            let step = (m.1 - last_b.0).hypot(m.2 - last_b.1);
            assert!(
                step <= crate::collide::SEPARATE_PER_TICK + 1e-4,
                "B 每個 tick 位移應 <= 0.1，實際為 {step}"
            );
            last_b = (m.1, m.2);
        }
        let dist = (last_a.0 - last_b.0).hypot(last_a.1 - last_b.1);
        if dist >= crate::collide::MIN_DIST - 1e-4 {
            break;
        }
    }
    let final_dist = (last_a.0 - last_b.0).hypot(last_a.1 - last_b.1);
    assert!(
        final_dist >= crate::collide::MIN_DIST - 1e-4,
        "10 個 tick 內兩人距離應 >= 0.6，實際為 {final_dist}"
    );
    assert!(ticks <= 10, "應在 10 個 tick 內分開");
}

#[tokio::test(start_paused = true)]
async fn a_crowd_standing_in_front_of_the_hall_door_does_not_stop_entry() {
    let room = spawn_room(RoomConfig::new(50));
    // 4 人並排站在殿門前 (z = -5.0)
    let mut c1 = connect_with(&room, 256).await;
    let mut c2 = connect_with(&room, 256).await;
    let mut c3 = connect_with(&room, 256).await;
    let mut c4 = connect_with(&room, 256).await;
    let mut p5 = connect_with(&room, 256).await;

    // 依移動額度將所有人繞過香爐走到殿門口附近
    for (wx, wz) in [(2.0, 5.0), (2.0, -4.0)] {
        sleep(Duration::from_secs(6)).await;
        c1.drain();
        c2.drain();
        c3.drain();
        c4.drain();
        p5.drain();
        c1.position(wx, wz, 0.0, false).await;
        c2.position(wx, wz, 0.0, false).await;
        c3.position(wx, wz, 0.0, false).await;
        c4.position(wx, wz, 0.0, false).await;
        p5.position(wx, wz, 0.0, false).await;
    }
    sleep(Duration::from_secs(3)).await;
    c1.drain();
    c2.drain();
    c3.drain();
    c4.drain();
    p5.drain();
    c1.position(-0.9, -5.0, 0.0, false).await;
    c2.position(-0.3, -5.0, 0.0, false).await;
    c3.position(0.3, -5.0, 0.0, false).await;
    c4.position(0.9, -5.0, 0.0, false).await;
    sleep(Duration::from_secs(3)).await;
    p5.drain();

    // 第 5 人走到前端殿門觸發線
    p5.position(0.0, -4.65, 0.0, false).await;
    sleep(Duration::from_secs(1)).await;
    p5.drain();

    // 送出切換場景
    p5.zone("hall").await;
    sleep(TICK * 2).await;

    let got = p5.drain();
    assert!(
        got.iter().any(|m| match m {
            ServerMessage::Zone { zone, .. } => zone == "hall",
            _ => false,
        }),
        "第 5 人在門前 1 公尺內應成功切換進殿，收到: {got:?}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_player_can_push_through_a_line_of_idle_players() {
    let room = spawn_room(RoomConfig::new(50));
    let b1 = connect(&room).await;
    let b2 = connect(&room).await;
    let b3 = connect(&room).await;
    let mut a = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    // 3 人橫排擋路站在 z = 8.0
    b1.position(-0.6, 8.0, 0.0, false).await;
    b2.position(0.0, 8.0, 0.0, false).await;
    b3.position(0.6, 8.0, 0.0, false).await;
    // A 站在橫排後方 z = 8.8
    a.position(0.0, 8.8, PI, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();

    // A 持續往前走 5 秒（朝 -z 方向前進）
    let mut cur_z = 8.8;
    for _ in 0..50 {
        cur_z -= 0.05;
        a.position(0.0, cur_z, PI, true).await;
        sleep(Duration::from_millis(100)).await;
    }

    // 取得最新 sync 或最新狀態，驗證 A 通過那條線 (z < 8.0)
    let syncs = corrections(&mut a);
    let final_z = syncs.last().map(|s| s.2).unwrap_or(cur_z);
    assert!(
        final_z < 8.0,
        "A 持續往前走 5 秒應能通過人牆 (z 應 < 8.0)，實際為 {final_z}"
    );
}

#[tokio::test(start_paused = true)]
async fn separation_moves_a_player_doing_a_station_action() {
    let room = spawn_room(RoomConfig::new(50));
    let mut b = connect(&room).await;
    let a = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    b.position(0.0, 8.0, 0.0, false).await;
    b.action("r1", "incense", true).await;
    sleep(TICK).await;
    b.drain();

    a.position(0.1, 8.0, 0.0, false).await;
    b.drain();
    sleep(TICK * 5).await;

    assert!(
        !corrections(&mut b).is_empty(),
        "上香中的 B 也要被分離機制推開"
    );
}

#[tokio::test(start_paused = true)]
async fn player_pushed_against_incense_burner_stops_and_pusher_is_blocked() {
    let room = spawn_room(RoomConfig::new(50));
    let mut b = connect(&room).await;
    let mut a = connect(&room).await;
    sleep(Duration::from_secs(2)).await;

    // 將 B 移至香爐南側外緣 (0.0, -0.85)（香爐障礙物邊界為 z <= -0.90）
    b.position(2.0, 5.0, 0.0, false).await;
    sleep(Duration::from_secs(4)).await;
    b.position(2.0, -0.85, 0.0, false).await;
    sleep(Duration::from_secs(4)).await;
    b.position(0.0, -0.85, 0.0, false).await;
    sleep(Duration::from_secs(2)).await;
    b.drain();

    // A 移動到 B 後方 (0.0, -0.2)
    a.position(2.0, 5.0, 0.0, false).await;
    sleep(Duration::from_secs(4)).await;
    a.position(2.0, -0.2, 0.0, false).await;
    sleep(Duration::from_secs(4)).await;
    a.position(0.0, -0.2, PI, false).await;
    sleep(Duration::from_secs(2)).await;
    a.drain();
    b.drain();

    // A 嘗試往前推擠 B：向 -z 移動，目標 (0.0, -0.70)
    a.position(0.0, -0.70, PI, true).await;
    sleep(TICK * 2).await;

    // 驗證 B 沒有被推進香爐 (z 必須 > -0.90)
    let b_syncs = corrections(&mut b);
    if let Some(sync) = b_syncs.last() {
        assert!(
            sync.2 >= -0.90,
            "B 絕不可被推進香爐障礙物內部 (z 應 >= -0.90)，實際為 {}",
            sync.2
        );
    }

    // 驗證 A 收到糾正，且 A 也絕不在香爐障礙物內部
    let a_syncs = corrections(&mut a);
    assert!(!a_syncs.is_empty(), "A 被香爐後的 B 阻擋應收到 sync 糾正");
    let a_last = a_syncs.last().unwrap();
    assert!(
        a_last.2 >= -0.90,
        "A 絕不可穿透至香爐障礙物內部 (z 應 >= -0.90)，實際為 {}",
        a_last.2
    );
}

// 出生避讓：有空位取第一個空位（含最後一個候選）；全都擠時取離最近的人最遠的，不是最後抽到的。
#[test]
fn spawn_picks_the_first_free_candidate_or_the_least_crowded_one() {
    // 只有一個人站在 x = 0：到最近的人的距離就是 |x|
    let nearest = |x: f64| x.abs();
    let pick = |xs: &[f64]| least_crowded(xs.iter().copied(), nearest);
    assert_eq!(pick(&[0.1, 0.7, 1.5]), 0.7);
    assert_eq!(pick(&[0.1, 0.2, 0.6]), 0.6);
    assert_eq!(pick(&[0.1, 0.5, 0.3]), 0.5);
    assert_eq!(pick(&[0.4]), 0.4);
}

#[test]
fn repeated_moves_against_the_same_history_do_not_keep_pushing() {
    // B 的歷史位置在 (0, 8)；A 從 (-0.6, 8) 在同一個 tick 內連送三次 (-0.1, 8)。
    // 第一次把 B 推到 0.25、A 留在 -0.35；之後兩人已經分開，B 不可再被推走。
    let now = Instant::now();
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let (a_tx, _a_rx) = mpsc::channel(32);
    let (b_tx, _b_rx) = mpsc::channel(32);
    let a = room
        .join("A".into(), AuthKind::Guest, 0, 0, a_tx, now)
        .unwrap();
    let b = room
        .join("B".into(), AuthKind::Guest, 0, 0, b_tx, now)
        .unwrap();
    for (who, x) in [(&a, -0.6), (&b, 0.0)] {
        let p = room.live(who).unwrap();
        (p.x, p.z) = (x, 8.0);
        p.trail = [(x, 8.0); 4];
    }
    let ms = Duration::from_millis;
    room.position(&a, -0.1, 8.0, 0.0, true, now);
    let first = room.live(&b).unwrap().x;
    assert!((first - 0.25).abs() < 1e-6, "第一次推到 0.25，實際 {first}");
    room.position(&a, -0.1, 8.0, 0.0, true, now + ms(30));
    room.position(&a, -0.1, 8.0, 0.0, true, now + ms(60));
    let b_x = room.live(&b).unwrap().x;
    let a_x = room.live(&a).unwrap().x;
    assert!((b_x - first).abs() < 1e-6, "B 不應再被推，實際 {b_x}");
    assert!(
        (b_x - a_x - crate::collide::MIN_DIST).abs() < 1e-6,
        "A {a_x}、B {b_x}"
    );
}

#[test]
fn sliding_along_an_obstacle_edge_is_not_corrected() {
    // 前端把貼著香爐的人推到障礙物邊界上沿邊滑動：邊界上的座標要算合法，不可退回原位。
    let now = Instant::now();
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let (a_tx, mut a_rx) = mpsc::channel(32);
    let a = room
        .join("A".into(), AuthKind::Guest, 0, 0, a_tx, now)
        .unwrap();
    let p = room.live(&a).unwrap();
    (p.x, p.z) = (1.3, -1.5);
    p.trail = [(1.3, -1.5); 4];
    while a_rx.try_recv().is_ok() {}
    room.position(&a, 1.25, -1.3, 0.0, true, now + Duration::from_millis(100));
    let p = room.live(&a).unwrap();
    assert_eq!((p.x, p.z), (1.25, -1.3));
    assert!(std::iter::from_fn(|| a_rx.try_recv().ok()).all(|m| kind(&m) != "sync"));
}

fn arena_of(messages: &[ServerMessage]) -> Vec<u8> {
    messages
        .iter()
        .filter_map(|m| match m {
            ServerMessage::Arena { layout } => Some(*layout),
            _ => None,
        })
        .collect()
}

#[tokio::test(start_paused = true)]
async fn arena_layout_broadcasts_to_the_whole_room() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    let mut c = connect(&room).await;
    c.enter_hall().await;
    a.enter_arena().await;
    b.drain();
    c.drain();
    a.arena(1).await;
    sleep(TICK).await;
    assert_eq!(arena_of(&a.drain()), vec![1], "the sender gets the echo");
    assert_eq!(arena_of(&b.drain()), vec![1], "courtyard");
    assert_eq!(arena_of(&c.drain()), vec![1], "hall");
}

#[tokio::test(start_paused = true)]
async fn arena_layout_ignored_from_outside_the_arena() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    let mut b = connect(&room).await;
    a.enter_arena().await;
    b.drain();
    b.arena(2).await;
    sleep(TICK).await;
    assert!(arena_of(&a.drain()).is_empty());
    assert!(arena_of(&b.drain()).is_empty());
    // 房間仍是原值：新玩家加入時不補送
    let mut c = connect(&room).await;
    sleep(TICK).await;
    assert!(arena_of(&c.drain()).is_empty());
}

#[tokio::test(start_paused = true)]
async fn arena_layout_same_value_is_not_rebroadcast() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    a.enter_arena().await;
    a.arena(1).await;
    sleep(TICK).await;
    assert_eq!(arena_of(&a.drain()), vec![1]);
    a.arena(1).await;
    sleep(TICK).await;
    assert!(arena_of(&a.drain()).is_empty());
}

#[tokio::test(start_paused = true)]
async fn arena_layout_is_replayed_after_welcome() {
    let room = spawn_room(RoomConfig::new(50));
    let mut a = connect(&room).await;
    // 佈置為 0：新玩家不補送
    let mut early = connect(&room).await;
    sleep(TICK).await;
    assert!(arena_of(&early.drain()).is_empty());
    a.enter_arena().await;
    a.arena(1).await;
    sleep(TICK).await;
    a.drain();
    let (out, mut rx) = mpsc::channel(64);
    let _who = join(&room, "新", AuthKind::Guest, out).await.unwrap();
    let got: Vec<ServerMessage> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert!(
        matches!(got.first(), Some(ServerMessage::Welcome { .. })),
        "{got:?}"
    );
    assert_eq!(arena_of(&got), vec![1]);
}

#[test]
fn football_routes_frames_scores_and_actions_and_restores_the_current_match() {
    let (mut room, who, mut rx) = bell_crew(Instant::now(), 3);
    room.config.session_clock = SessionClock::Fixed {
        base_ms: 1_800_000_000_000.,
    };
    let start = room.created;
    let player = &who[0];
    let spectator = &who[1];
    let outside = &who[2];
    for r in &mut rx {
        assert!(matches!(r.try_recv(), Ok(ServerMessage::Welcome { .. })));
        assert!(matches!(r.try_recv(), Ok(ServerMessage::Titles { .. })));
    }
    for w in [player, spectator] {
        room.live(w).unwrap().zone = &world::ARENA;
    }
    room.set_team(outside, 1, start);
    room.set_match(player, true, start);
    room.tick_match(start);
    assert!(rx.iter_mut().all(|r| r.try_recv().is_err()));
    room.set_arena(player, 1, start);
    room.set_match(outside, true, start);
    room.set_team(player, 1, start);
    room.set_match(player, true, start);
    for r in &mut rx {
        assert!(matches!(
            r.try_recv().unwrap(),
            ServerMessage::Arena { layout: 1 }
        ));
        assert!(matches!(
            r.try_recv().unwrap(),
            ServerMessage::Team { team: 1, .. }
        ));
        assert!(matches!(
            r.try_recv().unwrap(),
            ServerMessage::Match {
                on: true,
                ends_at: Some(1_800_000_300_000),
                ..
            }
        ));
    }
    let p = room.live(player).unwrap();
    (p.x, p.z) = (0.8, 0.);
    for k in 1..=60 {
        room.tick_match(start + Duration::from_millis((k * 1000u64).div_ceil(60)));
    }
    for r in &mut rx[..2] {
        assert_eq!(
            std::iter::from_fn(|| r.try_recv().ok())
                .filter(|m| matches!(m, ServerMessage::Balls { .. }))
                .count(),
            3
        );
    }
    assert!(rx[2].try_recv().is_err());
    let t = start + Duration::from_secs(1);
    let kick = |room: &mut Room, who, req: &str, dir| {
        room.action(who, req.into(), "kick".into(), Some(dir), t)
    };
    kick(&mut room, spectator, "watch", 0.);
    assert!(
        matches!(rx[1].try_recv().unwrap(), ServerMessage::Ack {ok:false,reason:Some(r),..} if r=="no_team")
    );
    kick(&mut room, player, "back", PI / 2.);
    assert!(
        matches!(rx[0].try_recv().unwrap(), ServerMessage::Ack {ok:false,reason:Some(r),..} if r=="out_of_reach")
    );
    assert!(rx[1].try_recv().is_err());
    kick(&mut room, player, "goal", -PI / 2.);
    kick(&mut room, player, "goal", -PI / 2.);
    for _ in 0..2 {
        assert!(matches!(
            rx[0].try_recv().unwrap(),
            ServerMessage::Ack { ok: true, .. }
        ));
    }
    assert!(matches!(
        rx[1].try_recv().unwrap(),
        ServerMessage::Action { code: 7, .. }
    ));
    assert!(rx[1].try_recv().is_err());
    assert!(room.live(player).unwrap().action.is_none());
    for k in 61..=160 {
        room.tick_match(start + Duration::from_millis((k * 1000u64).div_ceil(60)));
    }
    for (i, r) in rx.iter_mut().enumerate() {
        let msgs: Vec<_> = std::iter::from_fn(|| r.try_recv().ok()).collect();
        assert!(msgs.iter().any(|m| matches!(m,ServerMessage::Score {score:[1,0],side:0,by:Some(id),..} if id==&player.id)));
        if i == 2 {
            assert_eq!(kinds(&msgs), ["title", "score"]);
        }
    }
    let t = start + Duration::from_secs(3);
    let token = room.live(player).unwrap().token.clone();
    room.detach(&player.id, t);
    assert!(matches!(
        rx[2].try_recv().unwrap(),
        ServerMessage::Team { team: 0, .. }
    ));
    let (tx, mut resumed) = mpsc::channel(16);
    let back = room
        .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, t)
        .unwrap();
    assert!(
        matches!(resumed.try_recv().unwrap(),ServerMessage::Welcome {players,..} if players.iter().all(|p|p.team==0))
    );
    assert!(matches!(
        resumed.try_recv().unwrap(),
        ServerMessage::Arena { layout: 1 }
    ));
    assert!(matches!(
        resumed.try_recv().unwrap(),
        ServerMessage::Match {
            on: true,
            score: [1, 0],
            ends_at: Some(1_800_000_300_000),
            ..
        }
    ));
    room.set_team(&back, 2, t);
    room.set_arena(&back, 2, t);
    let p = room.live(&back).unwrap();
    (p.x, p.z) = (0., -11.8);
    room.switch_zone(&back, "courtyard", t);
    assert!(matches!(
        rx[2].try_recv().unwrap(),
        ServerMessage::Team { team: 2, .. }
    ));
    assert!(matches!(
        rx[2].try_recv().unwrap(),
        ServerMessage::Match {
            on: false,
            winner: None,
            ..
        }
    ));
    assert!(matches!(
        rx[2].try_recv().unwrap(),
        ServerMessage::Arena { layout: 2 }
    ));
    assert!(matches!(
        rx[2].try_recv().unwrap(),
        ServerMessage::Team { team: 0, .. }
    ));
}

#[test]
fn full_ball_queue_drops_only_the_frame_and_match_gauge_follows_room_lifetime() {
    let (mut room, who, mut rx) = bell_crew(Instant::now(), 1);
    room.config.session_clock = SessionClock::Fixed { base_ms: 1000. };
    let now = room.created;
    let w = &who[0];
    room.live(w).unwrap().zone = &world::ARENA;
    room.set_arena(w, 1, now);
    room.set_match(w, true, now);
    let (tx, _slow) = mpsc::channel(1);
    tx.try_send(rx[0].try_recv().unwrap()).unwrap();
    room.live(w).unwrap().link.as_mut().unwrap().tx = tx;
    room.tick_match(now + Duration::from_millis(17));
    let metrics = room.metrics.clone();
    assert!(
        metrics
            .render()
            .contains("temple_dropped_total{t=\"balls\"} 1\n")
    );
    assert!(metrics.render().contains("temple_matches 1\n"));
    assert!(room.live(w).is_some());
    drop(room);
    assert!(metrics.render().contains("temple_matches 0\n"));
}

#[test]
fn player_view_caps_velocity_and_prediction_and_expires_old_samples() {
    let (mut room, who, _rx) = bell_crew(Instant::now(), 1);
    let now = room.created;
    let w = &who[0];
    let p = room.live(w).unwrap();
    p.zone = &world::ARENA;
    (p.x, p.z) = (0., 0.);
    let ms = Duration::from_millis;
    room.position(w, 0., 0., 0., false, now);
    room.position(w, 0.6, 0.8, 0., true, now + ms(100));
    room.position(w, 0.6, 0.8, 0., true, now + ms(110));
    let p = room.live(w).unwrap();
    let v = p.sport_view(now + ms(310));
    assert!((v.vx - 2.4).abs() < 1e-8 && (v.vz - 3.2).abs() < 1e-8);
    assert!((v.x - 0.96).abs() < 1e-8 && (v.z - 1.28).abs() < 1e-8);
    assert_eq!(p.sport_view(now + ms(411)).vx, 0.);
    room.position(w, 0.7, 0.9, 0., false, now + ms(311));
    assert_eq!(room.live(w).unwrap().velocity, (0., 0.));
}

#[test]
fn football_clock_counts_spectators_but_excludes_disconnected_players() {
    let (mut room, who, mut rx) = bell_crew(Instant::now(), 2);
    room.config.session_clock = SessionClock::Fixed {
        base_ms: 1_800_000_000_000.,
    };
    let now = room.created;
    let host = &who[0];
    room.live(host).unwrap().zone = &world::ARENA;
    room.set_arena(host, 1, now);
    room.set_match(host, true, now);
    let end = now + Duration::from_secs(300);
    room.tick_match(end);
    let messages = std::iter::from_fn(|| rx[1].try_recv().ok()).collect::<Vec<_>>();
    assert!(matches!(
        messages.last(),
        Some(ServerMessage::Match {
            on: false,
            winner: Some(2),
            ends_at: None,
            ..
        })
    ));
    room.set_match(host, true, end);
    room.detach(&host.id, end);
    room.tick_match(end + Duration::from_millis(119_999));
    assert!(room.game.on());
    room.tick_match(end + Duration::from_secs(120));
    let messages = std::iter::from_fn(|| rx[1].try_recv().ok()).collect::<Vec<_>>();
    assert!(matches!(
        messages.last(),
        Some(ServerMessage::Match {
            on: false,
            winner: None,
            ends_at: None,
            ..
        })
    ));
}

fn badminton_room(
    now: Instant,
    players: usize,
) -> (Room, Vec<Who>, Vec<mpsc::Receiver<ServerMessage>>) {
    arena_sport_room(now, players, 2, (3.5, 4.6))
}

fn arena_sport_room(
    now: Instant,
    players: usize,
    layout: u8,
    (x, z): (f64, f64),
) -> (Room, Vec<Who>, Vec<mpsc::Receiver<ServerMessage>>) {
    // 最後一人留在庭院，驗證全房廣播。
    let (mut room, who, mut rx) = bell_crew(now, players + 1);
    room.created = now;
    room.config.session_clock = SessionClock::Fixed { base_ms: 1000. };
    for w in &who[..players] {
        let p = room.live(w).unwrap();
        p.zone = &world::ARENA;
        (p.x, p.z, p.team) = (x, z, 1);
    }
    room.set_arena(&who[0], layout, now);
    room.set_match(&who[0], true, now);
    for r in &mut rx {
        assert!(std::iter::from_fn(|| r.try_recv().ok()).any(|m| matches!(
            m,
            ServerMessage::Match {
                on: true,
                layout: active_layout, ends_at: Some(601000),
                ..
            } if active_layout == layout
        )));
    }
    (room, who, rx)
}

#[test]
fn badminton_rackets_reach_the_whole_room_and_snapshots() {
    let now = Instant::now();
    let (mut room, who, mut rx) = badminton_room(now, 9);
    room.action(&who[0], "hit".into(), "hit".into(), Some(0.), now);
    assert!(
        matches!(rx[0].try_recv().unwrap(),ServerMessage::Ack {ok:false,reason:Some(r),..} if r=="no_racket")
    );
    for (i, w) in who[..9].iter().enumerate() {
        room.action(w, "grab".into(), "grab".into(), Some(0.), now);
        let ack = std::iter::from_fn(|| rx[i].try_recv().ok())
            .find(|m| matches!(m, ServerMessage::Ack { .. }))
            .unwrap();
        if i == 8 {
            assert!(matches!(ack, ServerMessage::Ack {ok:false,reason:Some(r),..} if r=="empty"));
        } else {
            assert!(matches!(ack, ServerMessage::Ack { ok: true, .. }));
        }
    }
    room.tick_match(now + Duration::from_millis(17));
    for r in &mut rx {
        let ids: Vec<_> = std::iter::from_fn(|| r.try_recv().ok())
            .filter_map(|m| match m {
                ServerMessage::Hold { id, item: 1 } => Some(id),
                _ => None,
            })
            .collect();
        assert_eq!(
            ids,
            who[..8].iter().map(|w| w.id.clone()).collect::<Vec<_>>()
        );
    }
    let ServerMessage::Welcome { players, .. } = room.welcome(&room.players[&who[9].id]) else {
        panic!()
    };
    for p in players {
        assert_eq!(p.hold, u8::from(who[..8].iter().any(|w| w.id == p.id)));
    }
}

#[test]
fn leaving_or_resuming_before_the_next_step_cannot_restore_a_racket() {
    let now = Instant::now();
    for queued in [true, false] {
        for resume in [true, false] {
            let (mut room, who, mut rx) = badminton_room(now, 1);
            let w = &who[0];
            room.action(w, "grab".into(), "grab".into(), Some(0.), now);
            let t = now + Duration::from_millis(17);
            if !queued {
                room.tick_match(t);
            }
            let token = room.players[&w.id].token.clone();
            if resume {
                room.detach(&w.id, t);
                let (tx, mut back) = mpsc::channel(16);
                let restored = room
                    .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, t)
                    .unwrap();
                assert!(
                    matches!(back.try_recv().unwrap(),ServerMessage::Welcome{players,..} if players.iter().all(|p|p.hold==0))
                );
                room.set_team(&restored, 1, t);
                room.action(&restored, "hit".into(), "hit".into(), Some(0.), t);
                assert!(
                    std::iter::from_fn(|| back.try_recv().ok()).any(
                        |m| matches!(m,ServerMessage::Ack{reason:Some(r),..} if r=="no_racket")
                    )
                );
            } else {
                let p = room.live(w).unwrap();
                (p.x, p.z) = (0., -11.8);
                room.switch_zone(w, "courtyard", t);
            }
            room.tick_match(t + Duration::from_millis(17));
            let items: Vec<_> = std::iter::from_fn(|| rx[1].try_recv().ok())
                .filter_map(|m| match m {
                    ServerMessage::Hold { item, .. } => Some(item),
                    _ => None,
                })
                .collect();
            assert_eq!(items, if queued { vec![] } else { vec![1, 0] });
            assert_eq!(room.players[&w.id].hold, 0);
        }
    }
}

#[test]
fn accepted_jump_lasts_650_ms_and_retries_do_not_extend_it() {
    let now = Instant::now();
    let (mut room, who, _rx) = badminton_room(now, 1);
    let w = &who[0];
    room.action(w, "bad".into(), "jump".into(), None, now);
    assert!(!room.players[&w.id].sport_view(now).jumped);
    room.action(w, "jump".into(), "jump".into(), Some(0.), now);
    let edge = now + Duration::from_millis(650);
    room.action(w, "jump".into(), "jump".into(), Some(0.), edge);
    assert!(room.players[&w.id].sport_view(edge).jumped);
    assert!(
        !room.players[&w.id]
            .sport_view(edge + Duration::from_nanos(1))
            .jumped
    );
}

#[test]
fn all_badminton_endings_announce_match_before_clearing_rackets() {
    let now = Instant::now();
    for ending in ["button", "layout", "timeout", "empty", "winner"] {
        let (mut room, who, mut rx) = badminton_room(now, 1);
        let w = &who[0];
        room.action(w, "grab".into(), "grab".into(), Some(0.), now);
        let t = now + Duration::from_millis(17);
        room.tick_match(t);
        assert_eq!(room.players[&w.id].hold, 1);
        match ending {
            "button" => room.set_match(w, false, t),
            "layout" => room.set_arena(w, 1, t),
            "timeout" => room.tick_match(now + Duration::from_secs(600)),
            "empty" => {
                // 一般離場已歸還球拍，保留持拍值以獨立驗證空場結束的清理。
                room.live(w).unwrap().zone = &world::COURTYARD;
                room.tick_match(t + Duration::from_secs(120));
            }
            "winner" => {
                room.live(w).unwrap().z = 0.;
                for k in 2u64..6000 {
                    let t = now + Duration::from_millis((k * 1000).div_ceil(60));
                    if k % 240 == 2 {
                        room.action(w, k.to_string(), "hit".into(), Some(-PI / 2.), t);
                    }
                    room.tick_match(t);
                    while rx[0].try_recv().is_ok() {}
                    if !room.game.on() {
                        break;
                    }
                }
            }
            _ => unreachable!(),
        }
        assert!(!room.game.on(), "{ending}");
        let messages: Vec<_> = std::iter::from_fn(|| rx[1].try_recv().ok()).collect();
        let end = messages
            .iter()
            .position(|m| matches!(m, ServerMessage::Match { on: false, .. }))
            .unwrap();
        assert!(
            matches!(&messages[end+1],ServerMessage::Hold{id,item:0} if id==&w.id),
            "{ending}"
        );
        assert_eq!(room.players[&w.id].hold, 0);
    }
}

#[test]
fn slow_receiver_detaches_before_its_queued_grab_can_restore_hold() {
    let now = Instant::now();
    let (mut room, who, mut rx) = badminton_room(now, 2);
    for w in &who[..2] {
        room.action(w, "grab".into(), "grab".into(), Some(0.), now);
    }
    let (tx, _slow) = mpsc::channel(1);
    tx.try_send(rx[1].try_recv().unwrap()).unwrap();
    room.live(&who[1]).unwrap().link.as_mut().unwrap().tx = tx;
    room.tick_match(now + Duration::from_millis(17));
    assert!(room.players[&who[1].id].link.is_none());
    assert_eq!(room.players[&who[1].id].hold, 0);
    let holds: Vec<_> = std::iter::from_fn(|| rx[2].try_recv().ok())
        .filter_map(|m| match m {
            ServerMessage::Hold { id, item } => Some((id, item)),
            _ => None,
        })
        .collect();
    assert_eq!(holds, [(who[0].id.clone(), 1)]);
}

#[test]
fn volleyball_starts_on_layout_four() {
    let (mut room, who, mut rx) = bell_crew(Instant::now(), 1);
    let now = room.created;
    room.config.session_clock = SessionClock::Fixed { base_ms: 1000. };
    let host = &who[0];
    room.live(host).unwrap().zone = &world::ARENA;
    room.set_arena(host, 4, now);
    room.set_match(host, true, now);
    assert!(
        std::iter::from_fn(|| rx[0].try_recv().ok()).any(|m| matches!(
            m,
            ServerMessage::Match {
                on: true,
                layout: 4,
                score: [0, 0],
                ends_at: Some(601000),
                ..
            }
        ))
    );
}

#[test]
fn basketball_layout_three_starts_and_hold_reaches_the_whole_room_and_welcome() {
    let now = Instant::now();
    let (mut room, who, mut rx) = arena_sport_room(now, 1, 3, (0., 0.));
    let player = &who[0];
    room.action(player, "empty".into(), "shoot".into(), Some(0.), now);
    assert!(
        matches!(rx[0].try_recv().unwrap(),ServerMessage::Ack{ok:false,reason:Some(r),..} if r=="no_ball")
    );
    room.action(player, "pickup".into(), "grab".into(), Some(0.), now);
    assert!(matches!(
        rx[0].try_recv().unwrap(),
        ServerMessage::Ack { ok: true, .. }
    ));
    let t = now + Duration::from_millis(17);
    room.tick_match(t);
    for r in &mut rx {
        assert!(matches!(r.try_recv().unwrap(),ServerMessage::Hold{id,item:2} if id==player.id));
    }
    let (tx, mut newcomer) = mpsc::channel(16);
    room.join("看球".into(), AuthKind::Guest, 0, 0, tx, t)
        .unwrap();
    assert!(
        matches!(newcomer.try_recv().unwrap(),ServerMessage::Welcome{players,..} if players.iter().any(|p|p.id==player.id&&p.hold==2))
    );
    room.set_match(player, false, t);
    for r in &mut rx {
        let end = std::iter::from_fn(|| r.try_recv().ok())
            .filter(|m| matches!(m, ServerMessage::Match { .. } | ServerMessage::Hold { .. }))
            .collect::<Vec<_>>();
        assert!(
            matches!(end.as_slice(),[ServerMessage::Match{on:false,..},ServerMessage::Hold{id,item:0}] if id==&player.id)
        );
    }
    assert_eq!(room.players[&player.id].hold, 0);
}

#[test]
fn basketball_holder_leaving_or_disconnecting_drops_the_ball() {
    let now = Instant::now();
    for disconnect in [false, true] {
        let (mut room, who, mut rx) = arena_sport_room(now, 1, 3, (0., 0.));
        let player = &who[0];
        room.action(player, "pickup".into(), "grab".into(), Some(0.), now);
        let t = now + Duration::from_millis(17);
        room.tick_match(t);
        assert_eq!(room.players[&player.id].hold, 2);
        if disconnect {
            room.detach(&player.id, t);
        } else {
            let p = room.live(player).unwrap();
            (p.x, p.z) = (0., -11.8);
            room.switch_zone(player, "courtyard", t);
        }
        assert_eq!(room.players[&player.id].hold, 0);
        let items = std::iter::from_fn(|| rx[1].try_recv().ok())
            .filter_map(|m| match m {
                ServerMessage::Hold { id, item } if id == player.id => Some(item),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(items, [2, 0]);
        room.tick_match(t + Duration::from_millis(17));
        assert!(
            matches!(room.game.frame(1034),ServerMessage::Balls{balls,..} if balls[0].holder==0xff && balls[0].vx==1.)
        );
    }
}

#[test]
fn basketball_resume_between_grab_and_step_cancels_pending_possession() {
    let now = Instant::now();
    let (mut room, who, mut rx) = arena_sport_room(now, 1, 3, (0., 0.));
    let w = &who[0];
    room.action(w, "grab".into(), "grab".into(), Some(0.), now);
    let token = room.players[&w.id].token.clone();
    room.detach(&w.id, now);
    let (tx, mut back) = mpsc::channel(16);
    let w = room
        .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, now)
        .unwrap();
    assert!(
        matches!(back.try_recv().unwrap(),ServerMessage::Welcome{players,..} if players.iter().all(|p|p.hold==0))
    );
    room.set_team(&w, 1, now);
    room.action(&w, "shoot".into(), "shoot".into(), Some(0.), now);
    assert!(
        std::iter::from_fn(|| back.try_recv().ok())
            .any(|m| matches!(m,ServerMessage::Ack{reason:Some(r),..} if r=="no_ball"))
    );
    room.tick_match(now + Duration::from_millis(17));
    assert!(
        !std::iter::from_fn(|| rx[1].try_recv().ok())
            .any(|m| matches!(m, ServerMessage::Hold { item: 2, .. }))
    );
    assert!(
        matches!(room.game.frame(1017),ServerMessage::Balls{balls,..} if balls[0].holder==0xff)
    );
}

#[test]
fn basketball_room_scores_two_and_three_point_shots() {
    let now = Instant::now();
    for (x, points) in [(-9., 2), (0., 3)] {
        let (mut room, who, mut rx) = arena_sport_room(now, 1, 3, (0., 0.));
        room.game.set_basketball_random(|| 0.5);
        let w = &who[0];
        room.action(w, "grab".into(), "grab".into(), Some(0.), now);
        room.live(w).unwrap().x = x;
        let t = now + Duration::from_millis(17);
        room.tick_match(t);
        room.action(w, "shoot".into(), "shoot".into(), Some(-PI / 2.), t);
        let mut scores = vec![];
        for step in 2u64..180 {
            room.tick_match(now + Duration::from_millis((step * 1000).div_ceil(60)));
            while rx[0].try_recv().is_ok() {}
            scores.extend(
                std::iter::from_fn(|| rx[1].try_recv().ok())
                    .filter(|m| matches!(m, ServerMessage::Score { .. })),
            );
        }
        assert!(
            matches!(scores.as_slice(),[ServerMessage::Score{score,side:0,by:Some(id),reason,..}] if *score==[points,0] && id==&w.id && reason==&format!("basket{points}"))
        );
    }
}

/// 龍虎各一人在演武場，第三人在庭院旁觀。
fn dodgeball_room(now: Instant) -> (Room, Vec<Who>, Vec<mpsc::Receiver<ServerMessage>>) {
    let (mut room, who, mut rx) = bell_crew(now, 3);
    room.created = now;
    room.config.session_clock = SessionClock::Fixed { base_ms: 1000. };
    for (w, team, x) in [(&who[0], 1, 7.5), (&who[1], 2, -7.5)] {
        let p = room.live(w).unwrap();
        p.zone = &world::ARENA;
        (p.x, p.z, p.team) = (x, 0., team);
    }
    room.set_arena(&who[0], 5, now);
    for r in &mut rx {
        assert!(
            r.try_recv()
                .is_ok_and(|m| matches!(m, ServerMessage::Welcome { .. }))
        );
        assert!(matches!(r.try_recv(), Ok(ServerMessage::Titles { .. })));
        assert!(matches!(
            r.try_recv(),
            Ok(ServerMessage::Arena { layout: 5 })
        ));
    }
    (room, who, rx)
}

#[test]
fn dodgeball_start_checks_tick_players_and_announces_to_every_zone() {
    let now = Instant::now();
    let (mut room, who, mut rx) = dodgeball_room(now);
    for (zone, riding) in [(&world::COURTYARD, None), (&world::ARENA, Some(0))] {
        let p = room.live(&who[1]).unwrap();
        p.zone = zone;
        p.riding = riding;
        room.set_match(&who[0], true, now);
        assert!(!room.game.on());
        assert!(
            matches!(rx[0].try_recv(), Ok(ServerMessage::Error { code, .. }) if code == "need_teams")
        );
        assert!(rx.iter_mut().all(|r| r.try_recv().is_err()));
    }
    room.live(&who[1]).unwrap().riding = None;
    room.set_match(&who[0], true, now);
    for r in &mut rx {
        assert!(matches!(
            r.try_recv(),
            Ok(ServerMessage::Match {
                layout: 5,
                on: true,
                ends_at: None,
                ..
            })
        ));
        assert!(
            matches!(r.try_recv(), Ok(ServerMessage::Round { data, at:1000, countdown_ends_at:Some(4000) }) if data.no==1 && data.attack==0)
        );
    }
}

#[test]
fn dodgeball_join_resume_and_holder_departure() {
    for disconnect in [false, true] {
        let now = Instant::now();
        let (mut room, who, mut rx) = dodgeball_room(now);
        let w = &who[0];
        room.set_match(w, true, now);
        room.action(w, "grab".into(), "grab".into(), Some(0.), now);
        let t = now + Duration::from_millis(50);
        room.tick_match(t);
        let token = room.players[&w.id].token.clone();
        let (tx, mut joined) = mpsc::channel(16);
        room.join("訪客".into(), AuthKind::Guest, 0, 0, tx, t)
            .unwrap();
        let check_welcome = |r: &mut mpsc::Receiver<ServerMessage>, hold| {
            assert!(
                matches!(r.try_recv(),Ok(ServerMessage::Welcome{players,..}) if players.iter().any(|p|p.id==w.id && p.hold==hold))
            );
            assert!(matches!(
                r.try_recv(),
                Ok(ServerMessage::Arena { layout: 5 })
            ));
            assert!(matches!(
                r.try_recv(),
                Ok(ServerMessage::Match { on: true, .. })
            ));
            assert!(matches!(
                r.try_recv(),
                Ok(ServerMessage::Round {
                    at: 1050,
                    countdown_ends_at: Some(4000),
                    ..
                })
            ));
        };
        check_welcome(&mut joined, 3);
        if disconnect {
            room.detach(&w.id, t);
            let (tx, mut back) = mpsc::channel(16);
            let w = room
                .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, t)
                .unwrap();
            check_welcome(&mut back, 0);
            room.set_team(&w, 1, t);
            room.action(&w, "throw".into(), "shoot".into(), Some(0.), t);
            assert!(
                std::iter::from_fn(|| back.try_recv().ok())
                    .any(|m| matches!(m,ServerMessage::Ack{reason:Some(r),..} if r=="no_ball"))
            );
        } else {
            let p = room.live(w).unwrap();
            (p.x, p.z) = (0., -11.8);
            room.switch_zone(w, "courtyard", t);
        }
        assert_eq!(room.players[&w.id].hold, 0);
        for r in &mut rx[1..] {
            let holds: Vec<_> = std::iter::from_fn(|| r.try_recv().ok())
                .filter_map(|m| match m {
                    ServerMessage::Hold { id, item } if id == w.id => Some(item),
                    _ => None,
                })
                .collect();
            assert_eq!(holds, [3, 0]);
        }
    }
}

#[test]
fn dodgeball_broadcasts_hit_target_and_final_round_before_match_and_hold_clear() {
    let now = Instant::now();
    let (mut room, who, mut rx) = dodgeball_room(now);
    room.live(&who[1]).unwrap().x = 0.;
    room.set_match(&who[0], true, now);
    let mut hit = false;
    let mut held = false;
    for step in 1u64..6000 {
        let t = now + Duration::from_millis((step * 1000).div_ceil(60));
        if step == 181 {
            room.action(&who[0], "take".into(), "grab".into(), Some(0.), t);
        } else if step == 182 {
            room.action(&who[0], "throw".into(), "shoot".into(), Some(-PI / 2.), t);
        }
        room.tick_match(t);
        let messages: Vec<Vec<_>> = rx
            .iter_mut()
            .map(|r| std::iter::from_fn(|| r.try_recv().ok()).collect())
            .collect();
        if !hit
            && messages[2]
                .iter()
                .any(|m| matches!(m, ServerMessage::Score { .. }))
        {
            for msgs in &messages {
                assert!(msgs.iter().any(|m|matches!(m,ServerMessage::Score{target:Some(target),by:Some(by),reason,side:0,..} if target==&who[1].id && by==&who[0].id && reason=="hit")));
            }
            hit = true;
            room.live(&who[1]).unwrap().x = -7.5;
        }
        if !held
            && messages[2]
                .iter()
                .any(|m| matches!(m, ServerMessage::Score { score: [10, 9], .. }))
        {
            room.action(&who[1], "take".into(), "grab".into(), Some(0.), t);
            held = true;
        }
        if !room.game.on() {
            assert!(hit && held);
            for msgs in messages {
                assert!(
                    matches!(msgs.as_slice(),[ServerMessage::Score{score:[10,10],..},ServerMessage::Round{data,..},ServerMessage::Match{on:false,..},ServerMessage::Hold{id,item:0}] if data.no==2 && data.times.iter().all(Option::is_some) && id==&who[1].id)
                );
            }
            return;
        }
    }
    panic!("躲避球未結束");
}

#[test]
fn dodgeball_round_replay_handles_full_queues_and_a_room_resuming_at_once() {
    let now = Instant::now();
    let (mut room, who, _rx) = dodgeball_room(now);
    room.set_match(&who[0], true, now);
    // welcome、arena、match 已填滿佇列，round 無法送達時加入失敗。
    let (tx, _slow) = mpsc::channel(3);
    assert!(
        room.join("慢速".into(), AuthKind::Guest, 0, 0, tx, now)
            .is_none()
    );
    let mut links = Vec::new();
    while room.players.len() < MAX_ROOM_CAPACITY {
        let (tx, rx) = mpsc::channel(8);
        room.join("觀眾".into(), AuthKind::Guest, 0, 0, tx, now)
            .unwrap();
        links.push(rx);
    }
    let identities: Vec<_> = room
        .players
        .values()
        .map(|p| (p.id.clone(), p.token.clone(), p.name.clone()))
        .collect();
    for (id, _, _) in &identities {
        room.detach(id, now);
    }
    let t = now + Duration::from_millis(200);
    room.tick_match(t);
    for (id, token, name) in identities {
        let (tx, mut rx) = mpsc::channel(8);
        assert_eq!(
            room.resume(&token, name, AuthKind::Guest, None, None, tx, t)
                .unwrap()
                .id,
            id
        );
        let messages: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        assert_eq!(
            kinds(&messages),
            ["welcome", "arena", "match", "round", "titles"]
        );
        links.push(rx);
    }
}

#[test]
fn broom_transfer_is_atomic_and_recoverable() {
    let now = Instant::now();
    let (mut room, who, mut rx) = bell_crew(now, 3);
    let (giver, receiver) = (&who[0], &who[1]);
    room.change_broom(giver, BroomOp::Take, now);
    assert!(!room.players[&giver.id].broom);
    let p = room.live(giver).unwrap();
    (p.x, p.z) = world::TOOL_SHED_ENTRANCE;
    room.change_broom(giver, BroomOp::Take, now);
    room.change_broom(giver, BroomOp::Return, now);
    assert!(!room.players[&giver.id].broom);
    room.change_broom(giver, BroomOp::Take, now);
    let give = BroomOp::Give(receiver.id.clone());
    room.change_broom(giver, give.clone(), now);
    assert!(room.players[&giver.id].broom);
    let p = room.live(giver).unwrap();
    (p.x, p.z) = (1., 8.);
    room.change_broom(giver, give.clone(), now);
    room.change_broom(giver, give, now);
    assert!(!room.players[&giver.id].broom);
    assert!(room.players[&receiver.id].broom);
    for r in &mut rx {
        let transfers = std::iter::from_fn(|| r.try_recv().ok()).filter(|m|
            matches!(m, ServerMessage::Broom {id, held: false, to: Some(to)} if id == &giver.id && to == &receiver.id)
        ).count();
        assert_eq!(transfers, 1);
    }
    let token = room.players[&receiver.id].token.clone();
    room.detach(&receiver.id, now);
    let (tx, mut rx) = mpsc::channel(8);
    let resumed = room
        .resume(&token, "P1".into(), AuthKind::Guest, None, None, tx, now)
        .unwrap();
    assert!(
        matches!(rx.try_recv(), Ok(ServerMessage::Welcome {players, ..})
        if players.iter().any(|p| p.id == resumed.id && p.broom))
    );
    room.change_broom(&resumed, BroomOp::Drop, now);
    assert!(!room.players[&resumed.id].broom);
}

#[test]
fn slow_broom_receiver_recovers_with_the_room() {
    let now = Instant::now();
    let mut room = Room::new(1, RoomConfig::new(50), Arc::new(Metrics::default()));
    let mut members = Vec::new();
    for i in 0..MAX_ROOM_CAPACITY {
        let (tx, rx) = mpsc::channel(MAX_ROOM_CAPACITY + 1);
        let who = room
            .join(format!("P{i}"), AuthKind::Guest, 0, 0, tx, now)
            .unwrap();
        members.push((who, rx));
    }
    let giver = &members[0].0;
    let receiver = &members[1].0;
    let p = room.live(giver).unwrap();
    (p.x, p.z) = (0., 8.);
    p.broom = true;
    let p = room.live(receiver).unwrap();
    (p.x, p.z) = (1., 8.);
    let (tx, _slow) = mpsc::channel(1);
    tx.try_send(ServerMessage::Outfit {
        id: p.id.clone(),
        outfit: 0,
    })
    .unwrap();
    p.link.as_mut().unwrap().tx = tx;
    room.change_broom(giver, BroomOp::Give(receiver.id.clone()), now);
    assert!(room.players[&receiver.id].link.is_none());
    for (who, _) in &members {
        room.detach(&who.id, now);
    }
    let mut links = Vec::new();
    for (who, _) in members {
        let token = room.players[&who.id].token.clone();
        let name = room.players[&who.id].name.clone();
        let (tx, mut rx) = mpsc::channel(4);
        room.resume(&token, name, AuthKind::Guest, None, None, tx, now)
            .unwrap();
        assert!(
            matches!(rx.try_recv(), Ok(ServerMessage::Welcome {players, ..})
            if players.iter().filter(|p| p.broom).count() == 1 && players.iter().any(|p| p.name == "P1" && p.broom))
        );
        links.push(rx);
    }
}

#[test]
fn title_events_unlock_broadcast_and_respect_manual_selection() {
    use crate::titles::{TRACKS, track_index};
    let now = Instant::now();
    let (mut room, who, mut rx) = bell_crew(now, 2);
    let actor = &who[0];
    let index = |s: &str| track_index(s).unwrap();
    let prime = |room: &mut Room, id: &str| {
        let i = index(id);
        room.live(actor).unwrap().counts[i] = TRACKS[i].tiers[0] - 1;
    };
    room.set_title(actor, Some(index("bear")), now);
    assert!(!room.players[&actor.id].title_manual);
    for (id, action) in [
        ("bear", "bear_shake"),
        ("bell", "bell"),
        ("struck", "struck"),
        ("chant", "chant"),
    ] {
        prime(&mut room, id);
        room.action(actor, id.into(), action.into(), Some(0.), now);
        room.action(actor, id.into(), action.into(), Some(0.), now);
        if id == "chant" {
            room.action(actor, "end".into(), "chant_end".into(), Some(0.), now);
            let later = now + Duration::from_secs(24);
            room.tick(later);
            assert_eq!(
                room.players[&actor.id].counts[index(id)],
                TRACKS[index(id)].tiers[0] - 1
            );
            room.action(actor, "again".into(), action.into(), Some(0.), later);
            room.tick(later + Duration::from_secs(24));
        }
        assert_eq!(
            room.players[&actor.id].counts[index(id)],
            TRACKS[index(id)].tiers[0]
        );
        for (n, r) in rx.iter_mut().enumerate() {
            let msgs: Vec<_> = std::iter::from_fn(|| r.try_recv().ok()).collect();
            assert!(
                msgs.iter()
                    .any(|m| matches!(m,ServerMessage::Title{track:Some(s),..} if s==id))
            );
            assert_eq!(
                msgs.iter().any(
                    |m| matches!(m,ServerMessage::Titles{unlocked} if unlocked.contains_key(id))
                ),
                n == 0
            );
        }
    }
    room.set_title(actor, None, now);
    for foot in ["goal_left", "goal_right"] {
        room.live(actor).unwrap().foot = Some(index(foot));
        let score = |by| ServerMessage::Score {
            score: [1, 0],
            side: 0,
            reason: "goal".into(),
            by,
            target: None,
        };
        room.count_goal(&score(None), now);
        assert_eq!(room.players[&actor.id].counts[index(foot)], 0);
        room.count_goal(&score(Some(actor.id.clone())), now);
        assert!(room.players[&actor.id].title.is_none());
        room.set_title(actor, Some(index(foot)), now);
        assert!(
            std::iter::from_fn(|| rx[1].try_recv().ok())
                .any(|m| matches!(m,ServerMessage::Title{track:Some(s),..} if s==foot))
        );
        room.set_title(actor, None, now);
    }
}

#[test]
fn full_room_resumes_with_all_titles_and_merits() {
    let now = Instant::now();
    let (mut room, who, _links) = bell_crew(now, MAX_ROOM_CAPACITY);
    let i = crate::titles::track_index("struck").unwrap();
    for p in room.players.values_mut() {
        p.counts[i] = u32::MAX;
        p.title = Some(i);
        p.title_manual = true;
        p.merit = 100;
    }
    let p = &room.players[&who[0].id];
    let (token, name) = (p.token.clone(), p.name.clone());
    let (tx, mut rx) = mpsc::channel(room.config.outbound_capacity);
    let back = room
        .resume(&token, name, AuthKind::Guest, None, None, tx, now)
        .unwrap();
    room.count_title(&back.id, "struck", now);
    assert!(room.players[&back.id].title_manual);
    let msgs: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
    assert!(
        matches!(&msgs[0],ServerMessage::Welcome{players,..} if players.iter().all(|p|p.title.is_none() && p.merit==0))
    );
    assert_eq!(
        msgs.iter().filter(|m| kind(m) == "title").count(),
        MAX_ROOM_CAPACITY
    );
    assert_eq!(
        msgs.iter().filter(|m| kind(m) == "merit").count(),
        MAX_ROOM_CAPACITY
    );
    assert!(
        matches!(msgs.last(),Some(ServerMessage::Titles{unlocked}) if u8::from(unlocked["struck"])==3)
    );
}

#[test]
fn completed_chant_counts_when_next_action_arrives_before_tick() {
    let now = Instant::now();
    let (mut room, who, _rx) = bell_crew(now, 1);
    room.action(&who[0], "start".into(), "chant".into(), Some(0.), now);
    let finished = now + Duration::from_millis(24_001);
    room.action(&who[0], "next".into(), "bow".into(), Some(0.), finished);
    room.tick(finished);
    assert_eq!(
        room.players[&who[0].id].counts[crate::titles::track_index("chant").unwrap()],
        1
    );
}

#[test]
fn chat_budget_stays_with_the_player_across_resume() {
    let now = Instant::now();
    let (mut room, who, mut rx) = bell_crew(now, 1);
    let chats = |rx: &mut mpsc::Receiver<ServerMessage>| {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter(|m| matches!(m, ServerMessage::Chat { .. }))
            .count()
    };
    for _ in 0..4 {
        room.chat(&who[0], "hi".into(), now);
    }
    assert_eq!(chats(&mut rx[0]), 3, "burst");
    let token = room.players[&who[0].id].token.clone();
    let (tx, mut rx) = mpsc::channel(64);
    let back = room
        .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, now)
        .unwrap();
    room.chat(&back, "hi".into(), now);
    assert_eq!(chats(&mut rx), 0, "resume must not refill");
    room.chat(&back, "hi".into(), now + Duration::from_secs(2));
    assert_eq!(chats(&mut rx), 1, "one per two seconds");
}

#[test]
fn repeatable_actions_count_for_titles_only_after_their_cooldown() {
    let now = Instant::now();
    let (mut room, mut who, _rx) = bell_crew(now, 1);
    let at = |ms| now + Duration::from_millis(ms);
    for (n, (action, track, cooldown)) in [
        ("bell", "bell", 6_000),
        ("bear_shake", "bear", 2_000),
        ("struck", "struck", 30_000),
    ]
    .into_iter()
    .enumerate()
    {
        let i = crate::titles::track_index(track).unwrap();
        let act = |room: &mut Room, who: &Who, req: &str, t| {
            room.action(who, format!("{n}{req}"), action.into(), Some(0.), at(t));
            room.players[&who.id].counts[i]
        };
        assert_eq!(act(&mut room, &who[0], "a", 0), 1, "{action}");
        assert_eq!(act(&mut room, &who[0], "b", cooldown / 2), 1, "{action}");
        // 斷線恢復不能重置
        let token = room.players[&who[0].id].token.clone();
        let (tx, _link) = mpsc::channel(64);
        who[0] = room
            .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, now)
            .unwrap();
        assert_eq!(
            act(&mut room, &who[0], "c", cooldown * 3 / 4),
            1,
            "{action}"
        );
        // 網路抖動：比冷卻早一成以內仍要算
        assert_eq!(
            act(&mut room, &who[0], "d", cooldown * 9 / 10),
            2,
            "{action}"
        );
    }
    let i = crate::titles::track_index("bell").unwrap();
    room.live(&who[0]).unwrap().zone = &world::HALL;
    room.action(&who[0], "hall".into(), "bell".into(), Some(0.), at(60_000));
    assert_eq!(room.players[&who[0].id].counts[i], 2, "殿內敲鐘不計");
}

#[test]
fn resume_does_not_refill_the_movement_budget() {
    let now = Instant::now();
    let (mut room, who, _rx) = bell_crew(now, 1);
    room.live(&who[0]).unwrap().budget = 0.0;
    let token = room.players[&who[0].id].token.clone();
    let (tx, _link) = mpsc::channel(64);
    let back = room
        .resume(&token, "P0".into(), AuthKind::Guest, None, None, tx, now)
        .unwrap();
    let (x, z) = (room.players[&back.id].x, room.players[&back.id].z);
    room.position(&back, x + 0.9, z, 0.0, true, now);
    assert_eq!(room.players[&back.id].x, x);
    // 正常重連：照走路速度累積後就能走。
    let later = now + Duration::from_millis(200);
    room.position(&back, x + 0.9, z, 0.0, true, later);
    assert_eq!(room.players[&back.id].x, x + 0.9);
}

#[test]
fn throttled_rejection_is_sent_by_a_later_tick() {
    let now = Instant::now();
    let (mut room, who, mut rx) = bell_crew(now, 1);
    let syncs = |rx: &mut mpsc::Receiver<ServerMessage>| {
        std::iter::from_fn(|| rx.try_recv().ok())
            .filter(|m| kind(m) == "sync")
            .count()
    };
    let ms = Duration::from_millis;
    room.position(&who[0], 15.0, 8.0, 0.0, true, now);
    assert_eq!(syncs(&mut rx[0]), 1);
    room.position(&who[0], 15.0, 8.0, 0.0, true, now + ms(100));
    assert_eq!(syncs(&mut rx[0]), 0, "throttled");
    room.tick(now + CORRECTION_GAP);
    assert_eq!(syncs(&mut rx[0]), 1);
}

#[test]
#[allow(clippy::approx_constant)] // 3.14 是四捨五入後的值，不是 PI
fn snapshots_use_short_numbers() {
    let now = Instant::now();
    let (mut room, w, _rx) = bell_crew(now, 2);
    room.action(&w[0], "r1".into(), "bell".into(), Some(0.), now);
    let later = now + Duration::from_micros(500_123);
    room.action(&w[1], "r1".into(), "bell".into(), Some(0.), later);
    let p = room.live(&w[1]).unwrap();
    p.heading = -PI + 0.001234567;
    let snapshot = Room::snapshot(p);
    assert_eq!(snapshot.heading, -3.14);
    assert_eq!(snapshot.action.unwrap().started_at.fract(), 0.0);
}

#[tokio::test(start_paused = true)]
async fn lobby_refuses_to_open_more_rooms_than_its_cap() {
    let lobby = Lobby::new(RoomConfig::new(1), 2, Default::default());
    let join = || lobby.join("P".into(), AuthKind::Guest, None, None, None);
    let first = join().await.expect("room 1");
    let _second = join().await.expect("room 2");
    assert!(join().await.is_none(), "over the room cap");
    // 斷線保留中的玩家仍佔名額
    first.disconnect().await;
    assert!(join().await.is_none());
}
