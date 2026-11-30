//! 固定步長球體物理。運算順序與前端 world/ball.ts 一致。
use crate::sports::court::{Axis, Court};
use serde::Deserialize;

pub const BALL_DT: f64 = 1.0 / 60.0;
const BALL_MAX_SPEED: f64 = 30.0;
const BOUNCE_MIN: f64 = 0.5;
const NET_TANGENT: f64 = 0.5;
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
pub struct Ball {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BallParams {
    pub radius: f64,
    pub(crate) gravity: f64,
    drag_linear: f64,
    drag_quadratic: f64,
    restitution_ground: f64,
    roll_friction: f64,
    restitution_wall: f64,
    rest_linger: f64,
}

#[derive(Debug, Deserialize)]
pub struct Crossing {
    pub at: f64,
    pub dir: i8,
    pub y: f64,
    pub z: f64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepEvents {
    pub ground: bool,
    pub net: bool,
    pub cross_x: Option<Crossing>,
    #[serde(default)]
    pub rim: bool,
    #[serde(default)]
    pub board: bool,
    pub ring_down: Option<usize>,
}

pub fn ball_at_rest(b: &Ball, p: &BallParams) -> bool {
    b.vx == 0.0 && b.vy == 0.0 && b.vz == 0.0 && b.y <= p.radius + 1e-6
}

fn wall(position: &mut f64, speed: &mut f64, min: f64, max: f64, restitution: f64) {
    if *position < min {
        *position = min;
        if *speed < 0.0 {
            *speed = -*speed * restitution;
        }
    } else if *position > max {
        *position = max;
        if *speed > 0.0 {
            *speed = -*speed * restitution;
        }
    }
}

/// 球心到形狀最近點的接觸。重合時沿 +y 推出，方塊從頂面推出。
fn contact(b: &mut Ball, [cx, cy, cz]: [f64; 3], min: f64, top: f64, restitution: f64) -> bool {
    let (dx, dy, dz) = (b.x - cx, b.y - cy, b.z - cz);
    let d = (dx * dx + dy * dy + dz * dz).sqrt();
    if d >= min {
        return false;
    }
    let (nx, ny, nz, base_y) = if d < 1e-9 {
        (0., 1., 0., top)
    } else {
        (dx / d, dy / d, dz / d, cy)
    };
    b.x = cx + nx * min;
    b.y = base_y + ny * min;
    b.z = cz + nz * min;
    let vn = b.vx * nx + b.vy * ny + b.vz * nz;
    if vn < 0. {
        b.vx -= (1. + restitution) * vn * nx;
        b.vy -= (1. + restitution) * vn * ny;
        b.vz -= (1. + restitution) * vn * nz;
    }
    true
}

pub(crate) fn step_ball(b: &mut Ball, dt: f64, p: &BallParams, c: &Court) -> StepEvents {
    let from = [b.x, b.y, b.z];
    step_ball_from(b, from, dt, p, c)
}

/// from：這一步從哪裡算起（網的那一側、穿越平面）；上一步之後球被直接移動過（帶球）時傳移動前的位置。
pub(crate) fn step_ball_from(
    b: &mut Ball,
    [px, py, pz]: [f64; 3],
    dt: f64,
    p: &BallParams,
    c: &Court,
) -> StepEvents {
    let mut events = StepEvents::default();
    let r = p.radius;
    let speed = (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz).sqrt();
    let k = (1.0 - (p.drag_linear + p.drag_quadratic * speed) * dt).max(0.0);
    b.vx *= k;
    b.vy *= k;
    b.vz *= k;
    b.vy -= p.gravity * dt;
    let speed = (b.vx * b.vx + b.vy * b.vy + b.vz * b.vz).sqrt();
    if speed > BALL_MAX_SPEED {
        let f = BALL_MAX_SPEED / speed;
        b.vx *= f;
        b.vy *= f;
        b.vz *= f;
    }
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;
    if b.y < r {
        b.y = r;
        if b.vy < 0.0 {
            if -b.vy < BOUNCE_MIN {
                b.vy = 0.0;
            } else {
                b.vy = -b.vy * p.restitution_ground;
                events.ground = true;
            }
        }
    }
    if b.y <= r && b.vy == 0.0 {
        let h = (b.vx * b.vx + b.vz * b.vz).sqrt();
        let left = h - p.roll_friction * dt;
        if left < p.rest_linger {
            b.vx = 0.0;
            b.vz = 0.0;
        } else {
            b.vx *= left / h;
            b.vz *= left / h;
        }
    }

    wall(
        &mut b.x,
        &mut b.vx,
        c.bounds.min_x + r,
        c.bounds.max_x - r,
        p.restitution_wall,
    );
    wall(
        &mut b.z,
        &mut b.vz,
        c.bounds.min_z + r,
        c.bounds.max_z - r,
        p.restitution_wall,
    );
    if b.y > c.ceiling - r {
        b.y = c.ceiling - r;
        if b.vy > 0.0 {
            b.vy = 0.0;
        }
    }

    for q in &c.posts {
        if b.y > q.h {
            continue;
        }
        let dx = b.x - q.x;
        let dz = b.z - q.z;
        let d = (dx * dx + dz * dz).sqrt();
        let min = q.r + r;
        if d >= min {
            continue;
        }
        let (nx, nz) = if d < 1e-9 {
            (1.0, 0.0)
        } else {
            (dx / d, dz / d)
        };
        b.x = q.x + nx * min;
        b.z = q.z + nz * min;
        let vn = b.vx * nx + b.vz * nz;
        if vn < 0.0 {
            b.vx -= (1.0 + p.restitution_wall) * vn * nx;
            b.vz -= (1.0 + p.restitution_wall) * vn * nz;
        }
    }

    for q in &c.bars {
        let ex = q.bx - q.ax;
        let ez = q.bz - q.az;
        let len2 = ex * ex + ez * ez;
        let t = if len2 < 1e-12 {
            0.0
        } else {
            (((b.x - q.ax) * ex + (b.z - q.az) * ez) / len2).clamp(0.0, 1.0)
        };
        let nearest = [q.ax + ex * t, q.y, q.az + ez * t];
        contact(b, nearest, q.r + r, q.y, p.restitution_wall);
    }

    for q in &c.nets {
        if b.y < q.y0 || b.y > q.y1 {
            continue;
        }
        let (along, before, pos, normal, tangent) = match q.axis {
            Axis::X => (b.z, px, &mut b.x, &mut b.vx, &mut b.vz),
            Axis::Z => (b.x, pz, &mut b.z, &mut b.vz, &mut b.vx),
        };
        if along < q.from || along > q.to {
            continue;
        }
        let side = if before - q.at < 0.0 { -1.0 } else { 1.0 };
        if (*pos - q.at) * side >= r {
            continue;
        }
        events.net = true;
        *pos = q.at + side * r;
        if *normal * side < 0.0 {
            *normal = -*normal * q.restitution;
        }
        *tangent *= NET_TANGENT;
        b.vy *= NET_TANGENT;
    }

    for q in &c.boxes {
        let mid = (q.min_x + q.max_x) / 2.;
        let (a, e) = (px - mid, b.x - mid);
        if (a < 0. && e >= 0.) || (a > 0. && e <= 0.) {
            let f = a / (a - e);
            let y = py + (b.y - py) * f;
            let z = pz + (b.z - pz) * f;
            if (q.min_y..=q.max_y).contains(&y) && (q.min_z..=q.max_z).contains(&z) {
                b.x = if a < 0. { q.min_x - r } else { q.max_x + r };
                if b.vx * a < 0. {
                    b.vx = -b.vx * q.restitution;
                }
                events.board = true;
                continue;
            }
        }
        let nearest = [
            b.x.clamp(q.min_x, q.max_x),
            b.y.clamp(q.min_y, q.max_y),
            b.z.clamp(q.min_z, q.max_z),
        ];
        events.board |= contact(b, nearest, r, q.max_y, q.restitution);
    }
    for q in &c.rings {
        let (hx, hz) = (b.x - q.x, b.z - q.z);
        let h = (hx * hx + hz * hz).sqrt();
        if h < 1e-9 {
            continue;
        }
        let nearest = [q.x + (hx / h) * q.radius, q.y, q.z + (hz / h) * q.radius];
        events.rim |= contact(b, nearest, q.tube + r, q.y, q.restitution);
    }

    for &at in &c.planes {
        let a = px - at;
        let e = b.x - at;
        if (a < 0.0 && e >= 0.0) || (a > 0.0 && e <= 0.0) {
            let f = a / (a - e);
            events.cross_x = Some(Crossing {
                at,
                dir: if a < 0.0 { 1 } else { -1 },
                y: py + (b.y - py) * f,
                z: pz + (b.z - pz) * f,
            });
            break;
        }
    }
    for (i, q) in c.rings.iter().enumerate() {
        if py <= q.y || b.y > q.y {
            continue;
        }
        let f = (py - q.y) / (py - b.y);
        let dx = px + (b.x - px) * f - q.x;
        let dz = pz + (b.z - pz) * f - q.z;
        if (dx * dx + dz * dz).sqrt() < q.radius {
            events.ring_down = Some(i);
            break;
        }
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sports::court::{
        badminton_court, basketball_court, basketball_params, dodgeball_court, dodgeball_params,
        football_court, football_params, shuttle_params, volleyball_court, volleyball_params,
    };

    #[derive(Deserialize)]
    struct Script {
        params: std::collections::HashMap<String, BallParams>,
        court: std::collections::HashMap<String, Court>,
        cases: Vec<Case>,
    }
    #[derive(Deserialize)]
    struct Case {
        kind: Option<String>,
        name: String,
        ball: Ball,
        steps: usize,
        expected: Expected,
    }
    #[derive(Deserialize)]
    struct Expected {
        ball: Ball,
        events: Vec<Event>,
    }
    #[derive(Deserialize)]
    struct Event {
        step: usize,
        #[serde(flatten)]
        event: StepEvents,
    }

    #[test]
    fn replay_ball_script() {
        let script: Script =
            serde_json::from_str(include_str!("../tests/ball-script.json")).unwrap();
        assert_eq!(script.params["football"], *football_params());
        assert_eq!(script.params["shuttle"], *shuttle_params());
        assert_eq!(script.court["football"], *football_court());
        assert_eq!(script.court["badminton"], *badminton_court());
        assert_eq!(script.params["volleyball"], *volleyball_params());
        assert_eq!(script.court["volleyball"], *volleyball_court());
        assert_eq!(script.params["basketball"], *basketball_params());
        assert_eq!(script.court["basketball"], *basketball_court());
        assert_eq!(script.params["dodgeball"], *dodgeball_params());
        assert_eq!(script.court["dodgeball"], *dodgeball_court());
        for case in script.cases {
            let (params, court) = match case.kind.as_deref().unwrap_or("football") {
                "football" => (football_params(), football_court()),
                "shuttle" => (shuttle_params(), badminton_court()),
                "volleyball" => (volleyball_params(), volleyball_court()),
                "basketball" => (basketball_params(), basketball_court()),
                "dodgeball" => (dodgeball_params(), dodgeball_court()),
                kind => panic!("未知的球種 {kind}"),
            };
            let name = case.name;
            let mut b = case.ball;
            let mut expected_events = case.expected.events.into_iter();
            for step in 0..case.steps {
                let ev = step_ball(&mut b, BALL_DT, params, court);
                if ev.ground
                    || ev.net
                    || ev.cross_x.is_some()
                    || ev.board
                    || ev.rim
                    || ev.ring_down.is_some()
                {
                    let expected = expected_events
                        .next()
                        .unwrap_or_else(|| panic!("{name} 多出第 {step} 步事件"));
                    assert_eq!(
                        (step, ev.ground, ev.net),
                        (expected.step, expected.event.ground, expected.event.net),
                        "{name}"
                    );
                    assert_eq!(
                        (ev.board, ev.rim, ev.ring_down),
                        (
                            expected.event.board,
                            expected.event.rim,
                            expected.event.ring_down
                        ),
                        "{name} 第 {step} 步"
                    );
                    match (ev.cross_x, expected.event.cross_x) {
                        (Some(a), Some(e)) => {
                            assert_eq!((a.at, a.dir), (e.at, e.dir), "{name} 第 {step} 步");
                            assert!(
                                (a.y - e.y).abs() <= 1e-6 && (a.z - e.z).abs() <= 1e-6,
                                "{name} 第 {step} 步穿越點"
                            );
                        }
                        (None, None) => {}
                        _ => panic!("{name} 第 {step} 步穿越事件不符"),
                    }
                }
            }
            assert!(expected_events.next().is_none(), "{name} 缺少事件");
            let e = case.expected.ball;
            for (actual, expected) in [
                (b.x, e.x),
                (b.y, e.y),
                (b.z, e.z),
                (b.vx, e.vx),
                (b.vy, e.vy),
                (b.vz, e.vz),
            ] {
                assert!(
                    (actual - expected).abs() <= 1e-6,
                    "{name}，得到 {b:?}，預期 {e:?}"
                );
            }
            let rest = e.vx == 0.0 && e.vy == 0.0 && e.vz == 0.0 && e.y <= params.radius + 1e-6;
            assert_eq!(ball_at_rest(&b, params), rest, "{name}");
        }
    }
}
