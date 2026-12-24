//! 場景與動作的伺服器端定義。
//!
//! 數值必須與前端一致（由固定資料 `tests/world-geometry.json` 鎖住）：
//! - 庭院邊界、出生點：`web/src/game/world/layout.ts`（`WORLD_BOUNDS` 第 13 行、`SPAWN` 第 15 行）
//! - 殿內邊界、出入口與落點：`web/src/game/world/zones.ts`
//!   （`COURTYARD_DOOR` 第 77 行、`HALL_DOOR` 第 84 行、`ZONES` 第 86～112 行）
//! - 移動速度 3.2 m/s：`web/src/game/GameCore.ts` 的 `MOVE_SPEED`（第 57 行）
//! - 動作允許清單：`web/src/game/net/binaryFrame.ts` 的 `ACTION_CODES`（同時是 action 幀的動作編號，mock 伺服器也用它；
//!   前端玩法模組 `gameplay/modules/worship.ts`）。兩份由固定資料 `tests/protocol-v6.json` 的 `binary.action.codes` 鎖住。
//!
//! - 障礙物：`layout.ts` 的 `OBSTACLES`（主殿、鐘亭、香爐、石燈籠、樹）與 `zones.ts` 殿內的神龕、供桌、柱子，
//!   同樣已含角色半徑 `PLAYER_RADIUS` 的餘量。庭院的樹另列在 `COURTYARD_TREES`（`layout.ts` 的 `TREES`），
//!   `Zone::trees` 指向它，車輛物理世界據此分辨撞到的是樹。

use std::{f64::consts::PI, time::Duration};
use tokio::time::Instant;

/// 庭院工具間入口，座標抄自前端 world/layout.ts 的 TOOL_SHED_ENTRANCE。
pub const TOOL_SHED_ENTRANCE: (f64, f64) = (18.3, 9.5);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub min_x: f64,
    pub max_x: f64,
    pub min_z: f64,
    pub max_z: f64,
}
impl Rect {
    pub fn contains(&self, x: f64, z: f64) -> bool {
        (self.min_x..=self.max_x).contains(&x) && (self.min_z..=self.max_z).contains(&z)
    }
    pub const fn grow(&self, m: f64) -> Rect {
        Rect {
            min_x: self.min_x - m,
            max_x: self.max_x + m,
            min_z: self.min_z - m,
            max_z: self.max_z + m,
        }
    }
    /// 線段 (x0,z0)→(x1,z1) 是否穿過這個矩形的內部（Liang–Barsky）。
    pub fn crosses(&self, x0: f64, z0: f64, x1: f64, z1: f64) -> bool {
        let (dx, dz) = (x1 - x0, z1 - z0);
        let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
        for (d, lo, hi) in [
            (dx, self.min_x - x0, self.max_x - x0),
            (dz, self.min_z - z0, self.max_z - z0),
        ] {
            if d == 0.0 {
                if lo >= 0.0 || hi <= 0.0 {
                    return false;
                }
            } else {
                let (a, b) = if d > 0.0 {
                    (lo / d, hi / d)
                } else {
                    (hi / d, lo / d)
                };
                t0 = t0.max(a);
                t1 = t1.min(b);
            }
        }
        t0 < t1
    }
    pub fn clamp(&self, x: f64, z: f64) -> (f64, f64) {
        (
            x.clamp(self.min_x, self.max_x),
            z.clamp(self.min_z, self.max_z),
        )
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Pose {
    pub x: f64,
    pub z: f64,
    pub heading: f64,
}

/// 出入口：玩家站在 `rect`（容許 `PORTAL_TOLERANCE`）時可切到 `to`，並出現在 `spawn`。
#[derive(Debug)]
pub struct Portal {
    pub rect: Rect,
    pub to: &'static str,
    pub spawn: Pose,
}

#[derive(Debug)]
pub struct Zone {
    pub id: &'static str,
    pub bounds: Rect,
    pub spawn: Pose,
    pub portals: &'static [Portal],
    /// 不可走的矩形（已含角色半徑）。
    pub obstacles: &'static [Rect],
    /// 未加角色半徑的原始矩形。
    pub solids: &'static [Rect],
    /// `solids` 裡屬於樹的那些（同樣未加角色半徑，也都包含在 `solids` 裡）。
    /// 車輛物理世界據此把碰撞分成撞樹與撞牆。
    pub trees: &'static [Rect],
}
impl Zone {
    /// 從 (x0,z0) 直線走到 (x1,z1) 是否會穿過障礙物。障礙物先內縮 `OBSTACLE_TOLERANCE`，
    /// 貼著邊走、座標取到 0.01 的正常玩家不會被誤判。起點已在障礙物內時不擋（讓玩家走得出來）。
    pub fn blocked(&self, x0: f64, z0: f64, x1: f64, z1: f64) -> bool {
        self.obstacles.iter().any(|o| {
            let o = o.grow(-OBSTACLE_TOLERANCE);
            !o.contains(x0, z0) && o.crosses(x0, z0, x1, z1)
        })
    }

    /// (x, z) 是否在場景邊界內且不在任何加邊障礙物內。障礙物與 `blocked()` 一樣先內縮 `OBSTACLE_TOLERANCE`：
    /// 前端把貼牆的人推到障礙物邊界上、沿邊滑動，邊界上（含座標取到 0.01 的誤差）算合法。
    pub fn is_valid(&self, x: f64, z: f64) -> bool {
        self.bounds.contains(x, z)
            && !self
                .obstacles
                .iter()
                .any(|o| o.grow(-OBSTACLE_TOLERANCE).contains(x, z))
    }
}

/// 角色半徑，與前端 `PLAYER_RADIUS` 相同。
const PLAYER_RADIUS: f64 = 0.35;
/// 障礙物檢查的容許誤差（公尺）。
pub const OBSTACLE_TOLERANCE: f64 = 0.1;

const fn raw_solid(min_x: f64, max_x: f64, min_z: f64, max_z: f64) -> Rect {
    Rect {
        min_x,
        max_x,
        min_z,
        max_z,
    }
}
const fn raw_square(x: f64, z: f64, half: f64) -> Rect {
    raw_solid(x - half, x + half, z - half, z + half)
}
const fn raw_tree(x: f64, z: f64, scale: f64) -> Rect {
    raw_square(x, z, 0.5 * scale)
}

const fn pad_rects<const N: usize>(solids: &[Rect; N]) -> [Rect; N] {
    let mut out = [Rect {
        min_x: 0.0,
        max_x: 0.0,
        min_z: 0.0,
        max_z: 0.0,
    }; N];
    let mut i = 0;
    while i < N {
        out[i] = solids[i].grow(PLAYER_RADIUS);
        i += 1;
    }
    out
}

/// 出入口範圍的容許誤差（公尺）。
pub const PORTAL_TOLERANCE: f64 = 0.5;

/// 庭院裡樹以外的靜態物（建築、檔口、香爐、石燈籠），順序同 `layout.ts` 的 `SOLIDS` 前段。
const COURTYARD_STRUCTURES: [Rect; 8] = [
    raw_solid(-7.5, 7.5, -18.0, -6.2),  // 主殿
    raw_solid(10.0, 14.0, -6.0, -2.0),  // 鐘亭
    raw_solid(-15.5, -12.5, 8.0, 10.5), // 碰碰車檔口
    raw_square(0.0, -1.5, 0.9),         // 香爐
    raw_square(-4.0, 3.0, 0.35),        // 石燈籠
    raw_square(4.0, 3.0, 0.35),
    raw_square(-4.0, -4.0, 0.35),
    raw_square(4.0, -4.0, 0.35),
];

/// 庭院的樹（`layout.ts` 的 `TREES`，每棵是邊長 `scale` 的正方形）。`Zone::trees` 指向這份，
/// 車輛物理世界以它辨識撞到的是樹（`cars` 幀的 bump = 2）。
pub static COURTYARD_TREES: [Rect; 9] = [
    raw_tree(-16.0, -14.0, 1.3),
    raw_tree(-15.0, -4.0, 1.0),
    raw_tree(-17.0, 6.0, 1.2),
    raw_tree(-14.0, 14.0, 0.9),
    raw_tree(16.0, -14.0, 1.2),
    raw_tree(17.0, 5.0, 1.1),
    raw_tree(14.0, 14.0, 1.0),
    raw_tree(-9.0, 16.0, 0.8),
    raw_tree(9.0, 16.5, 0.9),
];

const fn concat_courtyard(a: &[Rect; 8], b: &[Rect; 9]) -> [Rect; 17] {
    let mut out = [a[0]; 17];
    let mut i = 0;
    while i < 8 {
        out[i] = a[i];
        i += 1;
    }
    while i < 17 {
        out[i] = b[i - 8];
        i += 1;
    }
    out
}

/// 庭院全部的靜態物（樹以外的在前、樹在後，與 `layout.ts` 的 `SOLIDS` 同序）。
pub static COURTYARD_SOLIDS: [Rect; 17] = concat_courtyard(&COURTYARD_STRUCTURES, &COURTYARD_TREES);
pub static COURTYARD_OBSTACLES: [Rect; 17] = pad_rects(&COURTYARD_SOLIDS);

pub static COURTYARD: Zone = Zone {
    id: "courtyard",
    bounds: Rect {
        min_x: -19.0,
        max_x: 19.0,
        min_z: -19.0,
        max_z: 18.0,
    },
    spawn: Pose {
        x: 0.0,
        z: 11.0,
        heading: PI,
    },
    portals: &[
        Portal {
            rect: Rect {
                min_x: -1.6,
                max_x: 1.6,
                min_z: -6.2,

                // 往門前延伸 0.35 公尺（原本 -5.0），與前端 zones.ts 的 COURTYARD_DOOR 一致
                max_z: -4.65,
            },
            to: "hall",
            spawn: Pose {
                x: 0.0,
                z: 7.4,
                heading: PI,
            },
        },
        // 山門前的可走範圍南緣，與前端 zones.ts 的 COURTYARD_GATE 一致
        Portal {
            rect: Rect {
                min_x: -2.2,
                max_x: 2.2,
                min_z: 17.2,
                max_z: 18.0,
            },
            to: "arena",
            spawn: Pose {
                x: 0.0,
                z: -10.0,
                heading: 0.0,
            },
        },
    ],
    obstacles: &COURTYARD_OBSTACLES,
    solids: &COURTYARD_SOLIDS,
    trees: &COURTYARD_TREES,
};

pub static HALL_SOLIDS: [Rect; 8] = [
    raw_solid(-7.6, 7.6, -9.0, -5.2), // 神龕台基
    raw_solid(-4.6, 4.6, -4.8, -4.0), // 供桌
    raw_square(-5.2, 5.0, 0.32),      // 柱子
    raw_square(-5.2, 1.0, 0.32),
    raw_square(-5.2, -3.0, 0.32),
    raw_square(5.2, 5.0, 0.32),
    raw_square(5.2, 1.0, 0.32),
    raw_square(5.2, -3.0, 0.32),
];
pub static HALL_OBSTACLES: [Rect; 8] = pad_rects(&HALL_SOLIDS);

pub static HALL: Zone = Zone {
    id: "hall",
    bounds: Rect {
        min_x: -7.4,
        max_x: 7.4,
        min_z: -5.2,
        max_z: 8.6,
    },
    spawn: Pose {
        x: 0.0,
        z: 7.4,
        heading: PI,
    },
    portals: &[Portal {
        rect: Rect {
            min_x: -1.4,
            max_x: 1.4,
            min_z: 8.15,
            max_z: 9.0,
        },
        to: "courtyard",
        spawn: Pose {
            x: 0.0,
            z: -3.6,
            heading: 0.0,
        },
    }],
    obstacles: &HALL_OBSTACLES,
    solids: &HALL_SOLIDS,
    trees: &[],
};

/// 演武場（山門外的廟埕）：沒有障礙物，數值與前端 zones.ts 的 `arena` 一致。
pub static ARENA: Zone = Zone {
    id: "arena",
    bounds: Rect {
        min_x: -18.0,
        max_x: 18.0,
        min_z: -12.0,
        max_z: 12.0,
    },
    spawn: Pose {
        x: 0.0,
        z: -10.0,
        heading: 0.0,
    },
    portals: &[Portal {
        rect: Rect {
            min_x: -2.2,
            max_x: 2.2,
            min_z: -12.0,
            max_z: -11.3,
        },
        to: "courtyard",
        spawn: Pose {
            x: 0.0,
            z: 15.8,
            heading: PI,
        },
    }],
    obstacles: &[],
    solids: &[],
    trees: &[],
};

pub static ZONES: [&Zone; 3] = [&COURTYARD, &HALL, &ARENA];

pub fn zone(id: &str) -> Option<&'static Zone> {
    ZONES.iter().copied().find(|z| z.id == id)
}

/// 動作允許清單（參拜玩法：合十、跪拜、誦經、上香、敲鐘），`chant_end` 是提前結束誦經（起身），
/// 由客戶端在誦經中點地面或按其他動作時送出，轉送給同場景的人讓他們看到的也停止。
/// 快照與廣播中的動作 id 只會來自這份清單。
///
/// 索引就是 action 二進位幀的動作編號（協定的一部分）：只能在尾端新增（舊客戶端收到不認得的編號會整則忽略），
/// 改順序或刪除要升協定版本。
pub const ACTIONS: [&str; 17] = [
    "bow",
    "prostrate",
    "chant",
    "chant_end",
    "incense",
    "bell",
    "jump",
    "kick",
    "hit",
    "shoot",
    "grab",
    "wanderer_kick_left",
    "wanderer_kick_right",
    "bear_shake",
    "flash_step_left",
    "flash_step_right",
    "struck",
];
const _: () = assert!(ACTIONS.len() <= 256);

/// 動作在清單中的索引（action 幀的動作編號）；不在清單內為 `None`。
pub fn action_code(id: &str) -> Option<u8> {
    ACTIONS.iter().position(|a| *a == id).map(|i| i as u8)
}

/// 回傳清單中的同名動作；不在清單內為 `None`。
pub fn action(id: &str) -> Option<&'static str> {
    ACTIONS.iter().copied().find(|a| *a == id)
}

pub fn is_sport_action(id: &str) -> bool {
    matches!(id, "kick" | "hit" | "shoot" | "grab")
}

/// 動作的持續時間（毫秒）。
/// 數值來源：
/// - "bow": 2200 ms (web/src/game/gameplay/modules/worship.ts:11)
/// - "prostrate": 8000 ms (web/src/game/gameplay/modules/worship.ts:15)
/// - "chant": 24000 ms (web/src/game/gameplay/modules/chant.ts:21)
/// - "chant_end": 800 ms (web/src/game/gameplay/modules/chant.ts:30)
/// - "incense": 6000 ms (web/src/game/gameplay/modules/worship.ts:49)
/// - "bell": 3400 ms (web/src/game/world/bell.ts:25，`BELL_MS`)
pub fn action_duration_ms(id: &str) -> Option<u64> {
    match id {
        "bow" => Some(2200),
        "prostrate" => Some(8000),
        "chant" => Some(24000),
        "chant_end" => Some(800),
        "incense" => Some(6000),
        "bell" => Some(3400),
        "kick" => Some(400),
        "hit" => Some(450),
        "shoot" => Some(500),
        "grab" => Some(300),
        "flash_step_left" | "flash_step_right" => Some(600),
        "wanderer_kick_left" | "wanderer_kick_right" => Some(850),
        _ => None,
    }
}

/// 合力敲鐘的加入窗口（毫秒），抄自前端 `BELL_JOIN_MS`（web/src/game/world/bell.ts:79）：
/// 開始時間與目前這一聲的開啟時刻相差不超過這個值的 bell 動作算同一聲（前端 `bellRingSlot`），
/// 加入者的動作時間軸對齊開啟者。
pub const BELL_JOIN_MS: u64 = 700;

/// 這次 bell 動作所屬那一聲的開啟時刻：與目前這一聲的開啟時刻 `open` 相差 ≤ `BELL_JOIN_MS` 是加入，
/// 回傳 `open`（開啟時刻不變）；沒有前一聲或相差更多則另開一聲，回傳 `now`。定點的結束時刻以它加動作時長計算。
pub fn bell_ring_start(open: Option<Instant>, now: Instant) -> Instant {
    match open {
        Some(t0) if now.saturating_duration_since(t0) <= Duration::from_millis(BELL_JOIN_MS) => t0,
        _ => now,
    }
}

/// action 幀是否送給同房所有場景（全寺都聽得見）：只有在庭院敲鐘；其他動作或場景只送同場景。
pub fn action_heard_everywhere(id: &str, zone_id: &str) -> bool {
    id == "bell" && zone_id == "courtyard"
}

/// 移動速度（公尺／秒），與前端 `MOVE_SPEED` 相同。
pub const MOVE_SPEED: f64 = 3.2;

/// `heading` 正規化到 (−π, π]。
pub fn normalize_heading(heading: f64) -> f64 {
    let wrapped = (heading + PI).rem_euclid(2.0 * PI) - PI;
    if wrapped <= -PI { PI } else { wrapped }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collide;
    use serde_json::{Value, json};

    #[test]
    fn bell_ring_start_joins_within_the_window_and_opens_otherwise() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        // 沒有前一聲：另開
        assert_eq!(bell_ring_start(None, t0), t0);
        // 剛好 700 ms 算加入，開啟時刻不變
        assert_eq!(bell_ring_start(Some(t0), t0 + ms(700)), t0);
        assert_eq!(bell_ring_start(Some(t0), t0), t0);
        // 701 ms 另開
        assert_eq!(bell_ring_start(Some(t0), t0 + ms(701)), t0 + ms(701));
        // 前一聲很久以前：另開
        let later = t0 + Duration::from_secs(3600);
        assert_eq!(bell_ring_start(Some(t0), later), later);
    }

    #[test]
    fn spawns_are_inside_bounds_and_do_not_retrigger_portals() {
        for z in ZONES {
            assert!(z.bounds.contains(z.spawn.x, z.spawn.z), "{}", z.id);
            for portal in z.portals {
                let target = zone(portal.to).unwrap();
                assert!(target.bounds.contains(portal.spawn.x, portal.spawn.z));
                // 落點不能落在目標場景任何出入口的容許範圍內，否則一進場就能立刻切回。
                for back in target.portals {
                    assert!(
                        !back
                            .rect
                            .grow(PORTAL_TOLERANCE)
                            .contains(portal.spawn.x, portal.spawn.z)
                    );
                }
            }
        }
    }

    #[test]
    fn spawns_are_clear_and_obstacles_block_straight_lines_only_through_them() {
        for z in ZONES {
            assert!(!z.obstacles.iter().any(|o| o.contains(z.spawn.x, z.spawn.z)));
            for portal in z.portals {
                let target = zone(portal.to).unwrap();
                let s = portal.spawn;
                assert!(!target.obstacles.iter().any(|o| o.contains(s.x, s.z)));
            }
        }
        // 穿過香爐（中心 0,-1.5，含餘量半寬 1.25）
        assert!(COURTYARD.blocked(0.0, 1.0, 0.0, -4.0));
        // 從旁邊繞過、貼著邊走都不算
        assert!(!COURTYARD.blocked(2.0, 1.0, 2.0, -4.0));
        assert!(!COURTYARD.blocked(1.25, 1.0, 1.25, -4.0));
        // 直接落在障礙物裡
        assert!(COURTYARD.blocked(0.0, 1.0, 0.0, -1.5));
        // 已經在裡面時可以走出來
        assert!(!COURTYARD.blocked(0.0, -1.5, 0.0, 1.0));
        // 殿內穿過柱子
        assert!(HALL.blocked(-6.5, 5.0, -4.0, 5.0));
    }

    #[test]
    fn heading_wraps_into_half_open_range() {
        assert_eq!(normalize_heading(0.5), 0.5);
        assert!((normalize_heading(7.0) - (7.0 - 2.0 * PI)).abs() < 1e-12);
        assert!((normalize_heading(-7.0) - (-7.0 + 2.0 * PI)).abs() < 1e-12);
        assert_eq!(normalize_heading(PI), PI);
        assert_eq!(normalize_heading(-PI), PI);
        assert!(normalize_heading(1e300).abs() <= PI);
    }

    #[test]
    fn padded_obstacles_equal_solids_grown_by_player_radius() {
        for z in ZONES {
            assert_eq!(z.obstacles.len(), z.solids.len(), "zone: {}", z.id);
            for (i, (obs, sol)) in z.obstacles.iter().zip(z.solids.iter()).enumerate() {
                let grown = sol.grow(0.35);
                assert!(
                    (obs.min_x - grown.min_x).abs() < 1e-9
                        && (obs.max_x - grown.max_x).abs() < 1e-9
                        && (obs.min_z - grown.min_z).abs() < 1e-9
                        && (obs.max_z - grown.max_z).abs() < 1e-9,
                    "zone {} obstacle {} does not match solid grown by 0.35: obs={:?}, grown={:?}",
                    z.id,
                    i,
                    obs,
                    grown
                );
            }
        }
    }

    #[test]
    fn courtyard_solids_contain_booth_rect() {
        // 檔口位置以 shared/vehicles.json 為唯一來源
        let r = &crate::vehicles::params::params().booth.rect;
        let booth = Rect {
            min_x: r.min_x as f64,
            max_x: r.max_x as f64,
            min_z: r.min_z as f64,
            max_z: r.max_z as f64,
        };
        assert!(COURTYARD.solids.contains(&booth));
    }

    #[test]
    fn courtyard_trees_are_solids_and_structures_are_not_trees() {
        assert!(COURTYARD.trees.iter().all(|t| COURTYARD.solids.contains(t)));
        // 樹以外的靜態物不被當成樹：主殿、鐘亭、檔口、香爐、4 座石燈籠
        let others = COURTYARD
            .solids
            .iter()
            .filter(|s| !COURTYARD.trees.contains(s));
        assert_eq!(others.count(), 8);
        assert!(HALL.trees.is_empty());
    }

    /// 抄自前端的場地與數值要和固定資料一致；固定資料由前端資料產生（更新方式見檔案的 `_comment`）。
    #[test]
    fn world_matches_shared_geometry() {
        let want: Value =
            serde_json::from_str(include_str!("../tests/world-geometry.json")).unwrap();
        let rect =
            |r: &Rect| json!({"minX": r.min_x, "maxX": r.max_x, "minZ": r.min_z, "maxZ": r.max_z});
        let pose = |p: &Pose| json!({"x": p.x, "z": p.z, "heading": p.heading});
        let rects = |list: &[Rect]| list.iter().map(rect).collect::<Vec<_>>();
        let durations: serde_json::Map<_, _> = ACTIONS
            .iter()
            .filter_map(|id| Some((id.to_string(), json!(action_duration_ms(id)?))))
            .collect();
        let zones: Vec<_> = ZONES
            .iter()
            .map(|z| {
                let portals: Vec<_> = z
                    .portals
                    .iter()
                    .map(|p| json!({"rect": rect(&p.rect), "to": p.to, "spawn": pose(&p.spawn)}))
                    .collect();
                json!({"id": z.id, "bounds": rect(&z.bounds), "spawn": pose(&z.spawn),
                    "portals": portals, "obstacles": rects(z.obstacles)})
            })
            .collect();
        let got = json!({
            "playerRadius": PLAYER_RADIUS,
            "moveSpeed": MOVE_SPEED,
            "bellJoinMs": BELL_JOIN_MS,
            "collide": {"bodyRadius": collide::BODY_RADIUS, "minDist": collide::MIN_DIST,
                "tolerance": collide::TOLERANCE, "separatePerTick": collide::SEPARATE_PER_TICK},
            "actionDurationMs": durations,
            "toolShedEntrance": {"x": TOOL_SHED_ENTRANCE.0, "z": TOOL_SHED_ENTRANCE.1},
            "courtyardTrees": rects(COURTYARD.trees),
            "zones": zones,
        });
        let mut want = want.as_object().unwrap().clone();
        want.remove("_comment");
        assert_same(&Value::Object(want), &got, "world-geometry.json");
    }

    /// 結構完全相同、數值相差小於 1e-9；不同時指出路徑。
    fn assert_same(want: &Value, got: &Value, path: &str) {
        const HINT: &str = "world.rs 與前端不同，更新方式見 tests/world-geometry.json 的 _comment";
        match (want, got) {
            (Value::Object(a), Value::Object(b)) => {
                assert!(
                    a.keys().eq(b.keys()),
                    "{path}: 欄位不同 {:?} != {:?}。{HINT}",
                    a.keys(),
                    b.keys()
                );
                for (key, value) in a {
                    assert_same(value, &b[key], &format!("{path}.{key}"));
                }
            }
            (Value::Array(a), Value::Array(b)) => {
                assert_eq!(a.len(), b.len(), "{path}: 數量不同。{HINT}");
                for (i, (a, b)) in a.iter().zip(b).enumerate() {
                    assert_same(a, b, &format!("{path}[{i}]"));
                }
            }
            (Value::Number(a), Value::Number(b)) => assert!(
                (a.as_f64().unwrap() - b.as_f64().unwrap()).abs() < 1e-9,
                "{path}: {a} != {b}。{HINT}"
            ),
            _ => assert_eq!(want, got, "{path}。{HINT}"),
        }
    }
}
