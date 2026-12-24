//! 羽球規則與 badminton.ts 共用重播資料，所有倒數均以模擬步數計。
use super::{
    Goal, Outcome, PlayerView,
    court::{
        HALF_LENGTH, HALF_WIDTH, RACK_X, RACK_Z, RACKETS, SERVE_X, SERVE_Y, badminton_court,
        shuttle_params,
    },
};
use crate::ball::{BALL_DT, Ball, step_ball};
use std::collections::VecDeque;

const SERVE_STEPS: u16 = 480;
/// 發球方有隊員但沒人持拍時，最多等這麼久才開始發球倒數。
const SERVE_ARM_STEPS: u16 = 1800;
const DEAD_STEPS: u16 = 120;
const TRAIL_STEPS: usize = 18;

#[derive(Debug, PartialEq)]
enum Phase {
    Serve,
    Rally,
    Dead,
}
#[derive(Debug)]
pub(super) struct Badminton {
    pub ball: Ball,
    phase: Phase,
    server: u8,
    remaining: u16,
    arm_left: u16,
    last: Option<(String, u8)>,
    since_hit: u16,
    trail: VecDeque<[f64; 3]>,
    holders: Vec<String>,
    queued: Vec<Outcome>,
}

impl Default for Badminton {
    fn default() -> Self {
        Self {
            ball: serve_ball(0),
            phase: Phase::Serve,
            server: 0,
            remaining: SERVE_STEPS,
            arm_left: SERVE_ARM_STEPS,
            last: None,
            since_hit: 0,
            trail: VecDeque::with_capacity(TRAIL_STEPS),
            holders: Vec::new(),
            queued: Vec::new(),
        }
    }
}

fn serve_ball(side: u8) -> Ball {
    Ball {
        x: if side == 0 { SERVE_X } else { -SERVE_X },
        y: SERVE_Y,
        ..Ball::default()
    }
}

impl Badminton {
    pub fn frozen(&self) -> bool {
        self.phase == Phase::Serve
    }

    fn serve(&mut self, side: u8) {
        self.ball = serve_ball(side);
        self.phase = Phase::Serve;
        self.server = side;
        self.remaining = SERVE_STEPS;
        self.arm_left = SERVE_ARM_STEPS;
        self.last = None;
        self.trail.clear();
    }

    fn point(&mut self, side: u8, reason: &'static str, by: Option<String>) -> Outcome {
        self.phase = Phase::Dead;
        self.remaining = DEAD_STEPS;
        self.server = side;
        self.trail.clear();
        Outcome::Score(Goal {
            target: None,
            side,
            by,
            reason,
            points: None,
        })
    }

    // 同一步內就重連時，玩家 id 仍相同。取消舊連線尚未送出的持拍變更。
    pub(super) fn remove_player(&mut self, id: &str) {
        self.holders.retain(|holder| holder != id);
        self.queued
            .retain(|o| !matches!(o, Outcome::Hold {id: holder, ..} if holder == id));
    }

    pub fn step(&mut self, players: &[PlayerView]) -> Vec<Outcome> {
        let mut out = std::mem::take(&mut self.queued);
        // 離場的人直接移除（hold 由房間清掉）；改成觀戰的人按不了 grab，由規則歸還並回報 hold 0
        self.holders.retain(|id| {
            let Some(p) = players.iter().find(|p| p.id == id) else {
                return false;
            };
            if p.team == 0 {
                out.push(Outcome::Hold {
                    id: id.clone(),
                    item: 0,
                });
            }
            p.team != 0
        });
        if self.frozen() {
            let mut mine = players
                .iter()
                .filter(|p| p.team == self.server + 1)
                .peekable();
            if self.arm_left > 0
                && mine.peek().is_some()
                && !mine.any(|p| self.holders.iter().any(|id| id == p.id))
            {
                self.arm_left -= 1;
                self.remaining = SERVE_STEPS;
                return out;
            }
            self.remaining -= 1;
            if self.remaining == 0 {
                let other = 1 - self.server;
                if players
                    .iter()
                    .any(|p| p.team == other + 1 && self.holders.iter().any(|id| id == p.id))
                {
                    self.serve(other);
                } else {
                    self.remaining = SERVE_STEPS;
                }
            }
            return out;
        }
        let b = &mut self.ball;
        step_ball(b, BALL_DT, shuttle_params(), badminton_court());
        self.since_hit = self.since_hit.saturating_add(1);
        if self.phase == Phase::Dead {
            self.remaining -= 1;
            if self.remaining == 0 {
                self.serve(self.server);
            }
        } else if b.y <= shuttle_params().radius + 1e-9 {
            if b.x.abs() <= HALF_LENGTH && b.z.abs() <= HALF_WIDTH {
                let side = u8::from(b.x > 0.);
                let by = self
                    .last
                    .take()
                    .filter(|(_, team)| *team == side + 1)
                    .map(|(id, _)| id);
                out.push(self.point(side, "rally", by));
            } else {
                let side = u8::from(matches!(self.last, Some((_, 1))));
                out.push(self.point(side, "out", None));
            }
        } else {
            if self.trail.len() == TRAIL_STEPS {
                self.trail.pop_front();
            }
            self.trail.push_back([b.x, b.y, b.z]);
        }
        out
    }

    pub fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        if !matches!(action, "grab" | "hit") {
            return Err("wrong_sport");
        }
        if !matches!(who.team, 1 | 2) {
            return Err("no_team");
        }
        if action == "grab" {
            return self.grab(who);
        }
        if !self.holders.iter().any(|id| id == who.id) {
            return Err("no_racket");
        }
        let serving = self.frozen();
        let side = who.team - 1;
        if self.phase == Phase::Dead || (serving && self.server != side) {
            return Err("out_of_reach");
        }
        let max_y = if who.jumped { 3.1 } else { 2.7 };
        let current = [self.ball.x, self.ball.y, self.ball.z];
        for [x, y, z] in std::iter::once(current).chain(self.trail.iter().rev().copied()) {
            let dx = x - who.x;
            let dz = z - who.z;
            if y < 0.1 || y > max_y || (dx * dx + dz * dz).sqrt() > 1.6 {
                continue;
            }
            if !serving
                && self
                    .last
                    .as_ref()
                    .is_some_and(|(_, team)| *team == who.team)
            {
                if self.since_hit < 30 {
                    return Err("out_of_reach");
                }
                let point = self.point(1 - side, "fault", None);
                self.queued.push(point);
                return Ok(());
            }
            let t = if serving {
                1.
            } else {
                (x.abs() / 6.).clamp(0., 1.)
            };
            let smash = !serving && y >= 2.3;
            let (h, v) = if serving || y < 1. {
                (6. + 16. * t, 17. + 3. * t)
            } else if smash {
                (18. + 7. * t, -7. + 9. * t + (2.7 - y).clamp(0., 0.5) * 3.)
            } else {
                (11. + 10. * t, 3. + 2.5 * t + (1.8 - y).clamp(0., 1.) * 7.)
            };
            let (mut fx, mut fz) = dir.sin_cos();
            if !smash {
                let target_x = if side == 0 { -HALF_LENGTH } else { HALF_LENGTH } / 2.;
                if serving {
                    // 發球不看面向，直接朝對方半場中心。
                    let (dx, dz) = (target_x - x, -z);
                    let distance = (dx * dx + dz * dz).sqrt();
                    (fx, fz) = (dx / distance, dz / distance);
                } else {
                    (fx, fz) = super::assist_aim(fx, fz, target_x - x, -z, false);
                }
            }
            self.ball = Ball {
                x,
                y,
                z,
                vx: fx * h,
                vy: v,
                vz: fz * h,
            };
            self.last = Some((who.id.to_owned(), who.team));
            self.since_hit = 0;
            self.phase = Phase::Rally;
            self.trail.clear();
            return Ok(());
        }
        Err("out_of_reach")
    }

    fn grab(&mut self, who: &PlayerView) -> Result<(), &'static str> {
        let dx = who.x.abs() - RACK_X;
        let dz = who.z - RACK_Z;
        if (dx * dx + dz * dz).sqrt() > 1.5 {
            return Err("out_of_reach");
        }
        let item = if let Some(i) = self.holders.iter().position(|id| id == who.id) {
            self.holders.remove(i);
            0
        } else {
            if self.holders.len() >= RACKETS {
                return Err("empty");
            }
            self.holders.push(who.id.to_owned());
            1
        };
        self.queued.push(Outcome::Hold {
            id: who.id.to_owned(),
            item,
        });
        Ok(())
    }
}
