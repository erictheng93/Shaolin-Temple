//! 躲避球的兩輪攻守與雙球模擬；規則內只使用固定步數。
use super::{
    Goal, Outcome, PlayerView,
    court::{DODGEBALL_X, INNER_HALF_LENGTH, INNER_HALF_WIDTH, dodgeball_court, dodgeball_params},
};
use crate::{
    ball::{BALL_DT, Ball, step_ball},
    protocol::{RoundData, RoundPhase, ServerMessage},
};
use std::collections::HashMap;

const COUNTDOWN: u32 = 180;
const ROUND_LIMIT: u32 = 36000;
const PROTECTION: u8 = 120;
const OUT_LIMIT: u8 = 120;
fn millis(steps: u32) -> u32 {
    steps * 50 / 3
}
fn in_inner(x: f64, z: f64) -> bool {
    x.abs() <= INNER_HALF_LENGTH && z.abs() <= INNER_HALF_WIDTH
}

#[derive(Debug, Clone, Copy)]
struct Done {
    ms: u32,
    goal: u8,
    hits: u8,
}
fn winner_of(a: Done, b: Done) -> u8 {
    use std::cmp::Ordering::*;
    match (a.hits >= a.goal, b.hits >= b.goal) {
        (true, false) => 0,
        (false, true) => 1,
        (true, true) => {
            let l = a.ms * u32::from(b.goal);
            let r = b.ms * u32::from(a.goal);
            if l.abs_diff(r) < 10 * u32::from(a.goal) * u32::from(b.goal) {
                2
            } else {
                u8::from(l > r)
            }
        }
        (false, false) => match (u16::from(a.hits) * u16::from(b.goal))
            .cmp(&(u16::from(b.hits) * u16::from(a.goal)))
        {
            Greater => 0,
            Less => 1,
            Equal => 2,
        },
    }
}

#[derive(Debug)]
struct Throw {
    by: String,
    team: u8,
    outside: bool,
}

#[derive(Debug)]
pub(super) struct DodgeBallState {
    pub ball: Ball,
    holder: Option<(String, u8)>,
    held_steps: u16,
    flying: Option<Throw>,
    idle: u16,
}
impl DodgeBallState {
    fn home(id: usize) -> Self {
        Self {
            ball: Ball {
                x: if id == 0 { DODGEBALL_X } else { -DODGEBALL_X },
                y: dodgeball_params().radius,
                ..Ball::default()
            },
            holder: None,
            held_steps: 0,
            flying: None,
            idle: 0,
        }
    }
    pub fn holder_n(&self) -> u8 {
        self.holder.as_ref().map_or(0xff, |(_, n)| *n)
    }
    fn follow(&mut self, p: &PlayerView) {
        self.ball = Ball {
            x: p.x,
            y: 0.9,
            z: p.z,
            vx: p.vx,
            vy: 0.,
            vz: p.vz,
        };
    }
    fn drop_ball(&mut self) {
        self.holder = None;
        self.idle = 0;
        let b = &mut self.ball;
        let d = (b.x * b.x + b.z * b.z).sqrt();
        (b.vx, b.vz) = if d < 1e-9 {
            (1., 0.)
        } else {
            (b.x / d, b.z / d)
        };
        b.vy = 0.;
    }
}

#[derive(Debug)]
pub(super) struct RoundState {
    pub data: RoundData,
    pub countdown_ms: u32,
}
impl RoundState {
    pub fn message(self, at: u64) -> ServerMessage {
        let countdown_ends_at = (self.data.phase == RoundPhase::Countdown)
            .then(|| at.saturating_add(self.countdown_ms.into()));
        ServerMessage::Round {
            data: self.data,
            at,
            countdown_ends_at,
        }
    }
}

#[derive(Debug)]
pub(super) struct Dodgeball {
    pub balls: [DodgeBallState; 2],
    attack: u8,
    phase: RoundPhase,
    count_left: u32,
    hits: u8,
    goal: u8,
    elapsed: u32,
    done: [Option<Done>; 2],
    protect: HashMap<String, u8>,
    outside: HashMap<String, u8>,
    queued: Vec<Outcome>,
}
impl Default for Dodgeball {
    fn default() -> Self {
        Self {
            balls: std::array::from_fn(DodgeBallState::home),
            attack: 0,
            phase: RoundPhase::Countdown,
            count_left: COUNTDOWN,
            hits: 0,
            goal: 0,
            elapsed: 0,
            done: [None; 2],
            protect: HashMap::new(),
            outside: HashMap::new(),
            queued: vec![],
        }
    }
}
impl Dodgeball {
    pub(super) fn remove_player(&mut self, id: &str) {
        for ball in &mut self.balls {
            if ball.holder.as_ref().is_some_and(|(who, _)| who == id) {
                ball.drop_ball();
            }
        }
        self.queued
            .retain(|event| !matches!(event, Outcome::Hold { id: who, .. } if who == id));
    }

    pub fn ready(players: &[PlayerView]) -> bool {
        players.iter().any(|p| p.team == 1) && players.iter().any(|p| p.team == 2)
    }
    pub fn round(&self) -> RoundState {
        RoundState {
            data: RoundData {
                no: self.attack + 1,
                attack: self.attack,
                phase: self.phase,
                hits: self.hits,
                goal: self.goal,
                elapsed_ms: millis(self.elapsed),
                times: self.done.map(|d| d.map(|d| d.ms)),
                goals: self.done.map(|d| d.map(|d| d.goal)),
            },
            countdown_ms: if self.phase == RoundPhase::Countdown {
                millis(self.count_left)
            } else {
                0
            },
        }
    }
    fn set_phase(&mut self, phase: RoundPhase, out: &mut Vec<Outcome>) {
        self.phase = phase;
        if phase == RoundPhase::Countdown {
            self.count_left = COUNTDOWN;
        }
        out.push(Outcome::Round(self.round()));
    }
    fn end_round(&mut self, out: &mut Vec<Outcome>) {
        self.done[self.attack as usize] = Some(Done {
            ms: millis(self.elapsed),
            goal: self.goal,
            hits: self.hits,
        });
        if let [Some(a), Some(b)] = self.done {
            out.push(Outcome::Round(self.round()));
            out.push(Outcome::End(winner_of(a, b)));
        } else {
            for ball in &self.balls {
                if let Some((id, _)) = &ball.holder {
                    out.push(Outcome::Hold {
                        id: id.clone(),
                        item: 0,
                    });
                }
            }
            self.balls = std::array::from_fn(DodgeBallState::home);
            self.attack = 1;
            self.hits = 0;
            self.goal = 0;
            self.elapsed = 0;
            self.protect.clear();
            self.outside.clear();
            self.set_phase(RoundPhase::Countdown, out);
        }
    }
    /// 回傳這一擊是否已結束本輪，同一步其餘的球和出界都不再計算。
    fn hit(
        &mut self,
        target: &str,
        reason: &'static str,
        by: Option<String>,
        out: &mut Vec<Outcome>,
    ) -> bool {
        self.hits += 1;
        self.protect.insert(target.to_owned(), PROTECTION);
        self.outside.remove(target);
        out.push(Outcome::Score(Goal {
            side: self.attack,
            by,
            target: Some(target.to_owned()),
            reason,
            points: None,
        }));
        if self.hits >= self.goal {
            self.end_round(out);
            true
        } else {
            false
        }
    }

    pub fn step(&mut self, players: &[PlayerView]) -> Vec<Outcome> {
        let mut out = std::mem::take(&mut self.queued);
        if self.done[1].is_some() {
            return out;
        }
        let defend = 2 - self.attack;
        let ready = Self::ready(players);
        match self.phase {
            RoundPhase::Countdown => {
                self.count_left -= 1;
                if self.count_left == 0 {
                    if ready {
                        self.goal =
                            (players.iter().filter(|p| p.team == defend).count().min(3) * 10) as u8;
                        self.set_phase(RoundPhase::Live, &mut out);
                    } else {
                        self.set_phase(RoundPhase::Waiting, &mut out);
                    }
                }
            }
            RoundPhase::Waiting if ready => self.set_phase(
                if self.goal == 0 {
                    RoundPhase::Countdown
                } else {
                    RoundPhase::Live
                },
                &mut out,
            ),
            RoundPhase::Waiting => {}
            RoundPhase::Live if !ready => self.set_phase(RoundPhase::Waiting, &mut out),
            RoundPhase::Live => {
                self.elapsed += 1;
                if self.elapsed >= ROUND_LIMIT {
                    self.end_round(&mut out);
                    return out;
                }
            }
        }
        self.protect.retain(|_, left| {
            *left -= 1;
            *left != 0
        });
        for i in 0..self.balls.len() {
            let state = &mut self.balls[i];
            if let Some((id, _)) = &state.holder {
                if let Some(p) = players.iter().find(|p| p.id == id) {
                    state.held_steps += 1;
                    if p.team != self.attack + 1 || state.held_steps >= 600 {
                        out.push(Outcome::Hold {
                            id: id.clone(),
                            item: 0,
                        });
                        state.drop_ball();
                    } else {
                        state.follow(p);
                    }
                } else {
                    state.drop_ball();
                }
                continue;
            }
            let b = &mut state.ball;
            let court = dodgeball_court();
            let params = dodgeball_params();
            let ev = step_ball(b, BALL_DT, params, court);
            state.idle += 1;
            if state.idle >= 1200 {
                *state = DodgeBallState::home(i);
                continue;
            }
            let Some(f) = &state.flying else { continue };
            let r = params.radius;
            let bounds = &court.bounds;
            if ev.ground
                || b.y <= r
                || b.x <= bounds.min_x + r
                || b.x >= bounds.max_x - r
                || b.z <= bounds.min_z + r
                || b.z >= bounds.max_z - r
            {
                state.flying = None;
                continue;
            }
            if self.phase != RoundPhase::Live || !f.outside || f.team != self.attack + 1 {
                continue;
            }
            let struck = players.iter().find(|p| {
                let dx = b.x - p.x;
                let dz = b.z - p.z;
                let base = if p.jumped { 0.4 } else { 0. };
                p.team == defend
                    && in_inner(p.x, p.z)
                    && !self.protect.contains_key(p.id)
                    && (dx * dx + dz * dz).sqrt() <= 0.3 + r
                    && b.y >= base - r
                    && b.y <= base + 1.3 + r
            });
            if let Some(p) = struck {
                b.vx = -b.vx * 0.3;
                b.vy = -b.vy * 0.3 + 1.;
                b.vz = -b.vz * 0.3;
                let thrower = state.flying.take().unwrap().by;
                if self.hit(p.id, "hit", Some(thrower), &mut out) {
                    return out;
                }
            }
        }
        self.outside
            .retain(|id, _| players.iter().any(|p| p.id == id));
        if self.phase == RoundPhase::Live {
            for p in players.iter().filter(|p| p.team == defend) {
                if in_inner(p.x, p.z) || self.protect.contains_key(p.id) {
                    self.outside.remove(p.id);
                    continue;
                }
                if let Some(n) = self.outside.get_mut(p.id) {
                    *n += 1;
                    if *n < OUT_LIMIT {
                        continue;
                    }
                } else {
                    self.outside.insert(p.id.to_owned(), 1);
                    continue;
                }
                if self.hit(p.id, "out_of_court", None, &mut out) {
                    break;
                }
            }
        }
        out
    }

    pub fn action(&mut self, p: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        if !matches!(action, "grab" | "shoot") {
            return Err("wrong_sport");
        }
        if !matches!(p.team, 1 | 2) {
            return Err("no_team");
        }
        if self.done[1].is_some() {
            return Err("out_of_reach");
        }
        let held = self
            .balls
            .iter_mut()
            .find(|b| b.holder.as_ref().is_some_and(|(id, _)| id == p.id));
        let item = if action == "shoot" {
            let state = held.ok_or("no_ball")?;
            let (fx, fz) = dir.sin_cos();
            state.holder = None;
            state.idle = 0;
            state.flying = Some(Throw {
                by: p.id.to_owned(),
                team: p.team,
                outside: !in_inner(p.x, p.z),
            });
            state.ball = Ball {
                x: p.x + fx * 0.3,
                y: 1.2,
                z: p.z + fz * 0.3,
                vx: fx * 13.,
                vy: 2.5,
                vz: fz * 13.,
            };
            0
        } else {
            if p.team != self.attack + 1 {
                return Err("not_attacking");
            }
            if held.is_some() {
                return Err("out_of_reach");
            }
            let mut best = None;
            let mut reach = 1.2;
            for (i, state) in self.balls.iter().enumerate() {
                let b = &state.ball;
                if state.holder.is_some() || b.y >= 1.6 {
                    continue;
                }
                let dx = b.x - p.x;
                let dz = b.z - p.z;
                let d = (dx * dx + dz * dz).sqrt();
                if d > reach || (best.is_some() && d == reach) {
                    continue;
                }
                best = Some(i);
                reach = d;
            }
            let state = &mut self.balls[best.ok_or("out_of_reach")?];
            state.holder = Some((p.id.to_owned(), p.n));
            state.held_steps = 0;
            state.flying = None;
            state.idle = 0;
            state.follow(p);
            3
        };
        self.queued.push(Outcome::Hold {
            id: p.id.to_owned(),
            item,
        });
        Ok(())
    }
}
