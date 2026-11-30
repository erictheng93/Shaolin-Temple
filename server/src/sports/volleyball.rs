//! 排球規則與 volleyball.ts 共用重播資料。
use super::{
    Goal, Outcome, PlayerView,
    court::{
        VOLLEY_HALF_LENGTH, VOLLEY_HALF_WIDTH, VOLLEY_SERVE_X, VOLLEY_SERVE_Y, volleyball_court,
        volleyball_params,
    },
};
use crate::ball::{BALL_DT, Ball, step_ball};
use std::collections::VecDeque;

const SERVE_STEPS: u16 = 480;
const DEAD_STEPS: u16 = 120;
const TRAIL_STEPS: usize = 18;

#[derive(Debug, PartialEq)]
enum Phase {
    Serve,
    Rally,
    Dead,
}
#[derive(Debug)]
pub(super) struct Volleyball {
    pub ball: Ball,
    phase: Phase,
    server: u8,
    remaining: u16,
    last: Option<(String, u8)>,
    since_hit: u16,
    trail: VecDeque<[f64; 3]>,
    touches: u8,
    queued: Vec<Outcome>,
}

impl Default for Volleyball {
    fn default() -> Self {
        Self {
            ball: serve_ball(0),
            phase: Phase::Serve,
            server: 0,
            remaining: SERVE_STEPS,
            last: None,
            since_hit: 0,
            trail: VecDeque::with_capacity(TRAIL_STEPS),
            touches: 0,
            queued: Vec::new(),
        }
    }
}

fn serve_ball(side: u8) -> Ball {
    Ball {
        x: if side == 0 {
            VOLLEY_SERVE_X
        } else {
            -VOLLEY_SERVE_X
        },
        y: VOLLEY_SERVE_Y,
        ..Ball::default()
    }
}

impl Volleyball {
    pub fn frozen(&self) -> bool {
        self.phase == Phase::Serve
    }

    fn serve(&mut self, side: u8) {
        self.ball = serve_ball(side);
        self.phase = Phase::Serve;
        self.server = side;
        self.remaining = SERVE_STEPS;
        self.last = None;
        self.touches = 0;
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

    pub fn step(&mut self, players: &[PlayerView]) -> Vec<Outcome> {
        let mut out = std::mem::take(&mut self.queued);
        if self.frozen() {
            self.remaining -= 1;
            if self.remaining == 0 {
                let other = 1 - self.server;
                if players.iter().any(|p| p.team == other + 1) {
                    self.serve(other);
                } else {
                    self.remaining = SERVE_STEPS;
                }
            }
            return out;
        }
        let b = &mut self.ball;
        step_ball(b, BALL_DT, volleyball_params(), volleyball_court());
        self.since_hit = self.since_hit.saturating_add(1);
        if self.phase == Phase::Dead {
            self.remaining -= 1;
            if self.remaining == 0 {
                self.serve(self.server);
            }
        } else if b.y <= volleyball_params().radius + 1e-9 {
            if b.x.abs() <= VOLLEY_HALF_LENGTH && b.z.abs() <= VOLLEY_HALF_WIDTH {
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
        if action != "hit" {
            return Err("wrong_sport");
        }
        if !matches!(who.team, 1 | 2) {
            return Err("no_team");
        }
        let serving = self.frozen();
        let side = who.team - 1;
        if self.phase == Phase::Dead || (serving && self.server != side) {
            return Err("out_of_reach");
        }
        let max_y = if who.jumped { 3.1 } else { 2.6 };
        let current = [self.ball.x, self.ball.y, self.ball.z];
        for [x, y, z] in std::iter::once(current).chain(self.trail.iter().rev().copied()) {
            let dx = x - who.x;
            let dz = z - who.z;
            if y < 0.2 || y > max_y || (dx * dx + dz * dz).sqrt() > 1.3 {
                continue;
            }
            let same_team = !serving
                && self
                    .last
                    .as_ref()
                    .is_some_and(|(_, team)| *team == who.team);
            if same_team {
                if self.since_hit < 30 {
                    return Err("out_of_reach");
                }
                if self.touches >= 3 {
                    let fault = self.point(1 - side, "fault", None);
                    self.queued.push(fault);
                    return Ok(());
                }
            }
            let d = x.abs();
            let (mut fx, mut fz) = dir.sin_cos();
            let forward = if side == 0 { -fx } else { fx };
            let shot = if serving {
                Shot::Serve
            } else if forward < 0.3 {
                Shot::Pass
            } else if y >= 2.6 && d <= 2. {
                Shot::Spike
            } else if y < 1.3 {
                Shot::Bump
            } else {
                Shot::Set
            };
            let (h, v) = shot.speed(d, y);
            if !matches!(shot, Shot::Pass | Shot::Spike) {
                let target_x = if side == 0 {
                    -VOLLEY_HALF_LENGTH
                } else {
                    VOLLEY_HALF_LENGTH
                } / 2.;
                (fx, fz) = super::assist_aim(fx, fz, target_x - x, -z, serving);
            }
            self.touches = if same_team { self.touches + 1 } else { 1 };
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
}

enum Shot {
    Serve,
    Pass,
    Spike,
    Bump,
    Set,
}

impl Shot {
    fn speed(&self, d: f64, y: f64) -> (f64, f64) {
        let (apex, distance) = match self {
            Self::Serve => (5.5, 17.),
            Self::Pass => ((y + 1.6).max(3.4), 3.2),
            Self::Bump => (5., 5. + 1.1 * d),
            Self::Set => ((y + 2.2).max(4.6), 5.5 + 1.15 * d),
            Self::Spike => return (12., (-2.6 + d + (3.1 - y).clamp(0., 0.5) * 6.).min(2.)),
        };
        let gravity = volleyball_params().gravity;
        let vertical = (2. * gravity * (apex - y)).sqrt();
        let time = vertical / gravity + ((2. * apex) / gravity).sqrt();
        (distance / time, vertical)
    }
}
