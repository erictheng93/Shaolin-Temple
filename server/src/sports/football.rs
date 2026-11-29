use std::collections::VecDeque;

use super::{
    PlayerView,
    court::{GOAL_HALF_WIDTH, GOAL_HEIGHT, GOAL_X, football_court, football_params},
};
use crate::{
    ball::{BALL_DT, Ball, step_ball},
    collide::BODY_RADIUS,
    protocol::BallState,
};

const KICK_MAX_Y: f64 = 1.0;
const KICK_REACH: f64 = 1.2;
// cos(70°)，與 football.ts 的出腳範圍一致。
const KICK_CONE_COS: f64 = 0.3420201433256687;
const FREEZE_STEPS: u16 = 60;
const TRAIL_STEPS: usize = 18;
const SCORER_STEPS: u16 = 600;

#[derive(Debug, PartialEq)]
enum Phase {
    Kickoff,
    Open,
    Goal,
}

#[derive(Debug)]
pub(super) struct Goal {
    pub side: u8,
    pub by: Option<String>,
    pub reason: &'static str,
}

#[derive(Debug)]
pub(super) struct Football {
    pub ball: Ball,
    phase: Phase,
    freeze: u16,
    kickoff_left: u16,
    goal_left: u16,
    toucher: Option<(String, u8)>,
    since_touch: u16,
    trail: VecDeque<[f64; 3]>,
}

fn centre_ball() -> Ball {
    Ball {
        y: football_params().radius,
        ..Ball::default()
    }
}

impl Default for Football {
    fn default() -> Self {
        Self {
            ball: centre_ball(),
            phase: Phase::Kickoff,
            freeze: FREEZE_STEPS,
            kickoff_left: 480,
            goal_left: 0,
            toucher: None,
            since_touch: 0,
            trail: VecDeque::with_capacity(TRAIL_STEPS),
        }
    }
}

fn dribble(ball: &mut Ball, player: &PlayerView, radius: f64) -> bool {
    if ball.y >= 0.5 {
        return false;
    }
    let dx = ball.x - player.x;
    let dz = ball.z - player.z;
    let distance = (dx * dx + dz * dz).sqrt();
    let min = BODY_RADIUS + radius;
    if distance >= min {
        return false;
    }
    let (nx, nz) = if distance < 1e-9 {
        (1., 0.)
    } else {
        (dx / distance, dz / distance)
    };
    ball.x = player.x + nx * min;
    ball.z = player.z + nz * min;
    let vn = ball.vx * nx + ball.vz * nz;
    let want = ((player.vx * nx + player.vz * nz) * 1.15).max(0.);
    if vn < want {
        ball.vx += (want - vn) * nx;
        ball.vz += (want - vn) * nz;
    }
    true
}

impl Football {
    pub fn frozen(&self) -> bool {
        self.freeze > 0
    }

    pub fn snapshot(&self) -> BallState {
        let b = &self.ball;
        BallState {
            id: 0,
            holder: 0xff,
            frozen: self.frozen(),
            x: b.x,
            y: b.y,
            z: b.z,
            vx: b.vx,
            vy: b.vy,
            vz: b.vz,
        }
    }

    fn reset_to_centre(&mut self) {
        self.ball = centre_ball();
        self.freeze = FREEZE_STEPS;
        self.phase = Phase::Open;
        self.since_touch = 0;
        self.trail.clear();
    }

    fn can_touch(&self, team: u8) -> bool {
        matches!(team, 1 | 2)
            && (self.phase == Phase::Open || (self.phase == Phase::Kickoff && team == 1))
    }

    fn touched(&mut self, player: &PlayerView) {
        self.toucher = Some((player.id.to_owned(), player.team));
        self.since_touch = 0;
        self.phase = Phase::Open;
    }

    pub fn step(&mut self, players: &[PlayerView]) -> Option<Goal> {
        if self.frozen() {
            self.freeze -= 1;
            return None;
        }
        let params = football_params();
        let ev = step_ball(&mut self.ball, BALL_DT, params, football_court());
        self.since_touch = self.since_touch.saturating_add(1);
        if self.phase == Phase::Goal {
            self.goal_left -= 1;
            if self.goal_left == 0 {
                self.reset_to_centre();
            }
            return None;
        }
        if let Some(c) = ev.cross_x
            && f64::from(c.dir) * c.at > 0.
            && c.z.abs() < GOAL_HALF_WIDTH - params.radius
            && c.y < GOAL_HEIGHT - params.radius
        {
            let side = u8::from(c.at > 0.);
            let (by, reason) = match self
                .toucher
                .as_ref()
                .filter(|_| self.since_touch <= SCORER_STEPS)
            {
                Some((_, team)) if team - 1 != side => (None, "own_goal"),
                Some((id, _)) => (Some(id.clone()), "goal"),
                None => (None, "goal"),
            };
            self.phase = Phase::Goal;
            self.goal_left = 120;
            self.trail.clear();
            return Some(Goal { side, by, reason });
        }

        for player in players {
            if self.can_touch(player.team) && dribble(&mut self.ball, player, params.radius) {
                self.touched(player);
            }
        }
        if self.phase == Phase::Kickoff {
            self.kickoff_left -= 1;
            if self.kickoff_left == 0 {
                self.phase = Phase::Open;
            }
        }
        if self.since_touch > 1200 && (self.ball.x.abs() > GOAL_X || self.ball.z.abs() > 7.5) {
            self.reset_to_centre();
            return None;
        }

        if self.trail.len() == TRAIL_STEPS {
            self.trail.pop_front();
        }
        self.trail
            .push_back([self.ball.x, self.ball.y, self.ball.z]);
        None
    }

    pub fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        if action != "kick" {
            return Err("wrong_sport");
        }
        if !matches!(who.team, 1 | 2) {
            return Err("no_team");
        }
        if self.frozen() || !self.can_touch(who.team) {
            return Err("out_of_reach");
        }

        let (fx, fz) = dir.sin_cos();
        let current = [self.ball.x, self.ball.y, self.ball.z];
        for [x, y, z] in std::iter::once(current).chain(self.trail.iter().rev().copied()) {
            let dx = x - who.x;
            let dz = z - who.z;
            let distance = (dx * dx + dz * dz).sqrt();
            if y >= KICK_MAX_Y
                || distance > KICK_REACH
                || (distance > 1e-9 && (dx * fx + dz * fz) / distance < KICK_CONE_COS)
            {
                continue;
            }
            self.ball = Ball {
                x,
                y,
                z,
                vx: fx * 12.,
                vy: 2.5,
                vz: fz * 12.,
            };
            self.touched(who);
            return Ok(());
        }
        Err("out_of_reach")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use serde_json::{Value, json};
    use std::f64::consts::FRAC_PI_2;

    #[derive(Deserialize)]
    struct Case<'a> {
        name: String,
        steps: usize,
        #[serde(borrow)]
        players: Vec<PlayerView<'a>>,
        script: Vec<Command<'a>>,
        expected: Value,
    }

    #[derive(Deserialize)]
    struct Command<'a> {
        at: usize,
        #[serde(default, borrow)]
        set: Vec<PlayerView<'a>>,
        action: Option<Action>,
    }

    #[derive(Deserialize)]
    struct Action {
        n: u8,
        action: String,
        dir: f64,
    }

    fn near(value: f64, expected: &Value, name: &str) {
        let expected = expected.as_f64().unwrap();
        assert!(
            (value - expected).abs() < 1e-6,
            "{name}: {value} != {expected}"
        );
    }

    #[test]
    fn football_matches_shared_scripts() {
        #[derive(Deserialize)]
        struct Fixture<'a> {
            #[serde(borrow)]
            cases: Vec<Case<'a>>,
        }
        let file: Fixture =
            serde_json::from_str(include_str!("../../tests/football-script.json")).unwrap();
        assert!(file.cases.len() >= 10);
        for Case {
            name,
            steps,
            mut players,
            script,
            expected,
        } in file.cases
        {
            let mut football = Football::default();
            let mut acks = Vec::new();
            let mut outcomes = Vec::new();
            let mut samples = expected["samples"].as_array().unwrap().iter();
            let mut script = script.into_iter().peekable();
            for step in 0..steps {
                while let Some(command) = script.next_if(|command| command.at == step) {
                    for p in command.set {
                        let index = players.iter().position(|who| who.n == p.n).unwrap();
                        players[index] = p;
                    }
                    if let Some(a) = command.action {
                        let player = players.iter().find(|who| who.n == a.n).unwrap();
                        acks.push(football.action(player, &a.action, a.dir).err());
                    }
                }
                for p in &mut players {
                    p.x += p.vx / 60.;
                    p.z += p.vz / 60.;
                }
                if let Some(goal) = football.step(&players) {
                    outcomes.push(json!({"step": step, "side": goal.side, "by": goal.by, "reason": goal.reason}));
                }
                if step % 30 == 29 {
                    let sample = samples.next().unwrap();
                    assert_eq!(sample["step"], step, "{name}");
                    assert_eq!(sample["frozen"], football.frozen(), "{name}");
                    near(football.ball.x, &sample["x"], &name);
                    near(football.ball.y, &sample["y"], &name);
                    near(football.ball.z, &sample["z"], &name);
                }
            }
            assert!(
                samples.next().is_none() && script.next().is_none(),
                "{name}"
            );
            assert_eq!(json!(acks), expected["acks"], "{name}");
            assert_eq!(json!(outcomes), expected["outcomes"], "{name}");
            let want = &expected["ball"];
            let b = football.ball;
            assert_eq!(want["frozen"], football.frozen(), "{name}");
            for (key, value) in [
                ("x", b.x),
                ("y", b.y),
                ("z", b.z),
                ("vx", b.vx),
                ("vy", b.vy),
                ("vz", b.vz),
            ] {
                near(value, &want[key], &name);
            }
        }
    }

    #[test]
    fn kick_requires_height_below_one_metre() {
        let who = PlayerView {
            id: "d",
            n: 0,
            x: 0.8,
            z: 0.,
            vx: 0.,
            vz: 0.,
            team: 1,
        };
        let mut f = Football {
            freeze: 0,
            ..Football::default()
        };
        f.ball.y = 1.;
        assert_eq!(f.action(&who, "kick", -FRAC_PI_2), Err("out_of_reach"));
        f.ball.y = 0.999;
        assert!(f.action(&who, "kick", -FRAC_PI_2).is_ok());
    }

    #[test]
    fn credit_expires_after_six_hundred_steps() {
        for (since_touch, by) in [(599, Some("d")), (600, None)] {
            let mut f = Football {
                freeze: 0,
                since_touch,
                toucher: Some(("d".into(), 1)),
                ball: Ball {
                    x: -GOAL_X + 0.01,
                    vx: -3.,
                    ..centre_ball()
                },
                ..Football::default()
            };
            let goal = f.step(&[]).unwrap();
            assert_eq!(
                (goal.side, goal.reason, goal.by.as_deref()),
                (0, "goal", by)
            );
        }
    }
}
