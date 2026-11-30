use std::collections::VecDeque;

use super::{
    Goal, PlayerView,
    court::{GOAL_HALF_WIDTH, GOAL_HEIGHT, GOAL_X, football_court, football_params},
};
use crate::{
    ball::{BALL_DT, Ball, step_ball_from},
    collide::BODY_RADIUS,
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
pub(super) struct Football {
    pub ball: Ball,
    phase: Phase,
    freeze: u16,
    kickoff_left: u16,
    goal_left: u16,
    toucher: Option<(String, u8)>,
    since_touch: u16,
    trail: VecDeque<[f64; 3]>,
    // 上一步帶球之前球的位置：帶球是直接移動球，下一步從這裡算網與球門線。
    pushed_from: Option<[f64; 3]>,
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
            pushed_from: None,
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

    fn reset_to_centre(&mut self) {
        self.ball = centre_ball();
        self.freeze = FREEZE_STEPS;
        self.phase = Phase::Open;
        self.since_touch = 0;
        self.trail.clear();
        self.pushed_from = None;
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
        let from = self
            .pushed_from
            .take()
            .unwrap_or([self.ball.x, self.ball.y, self.ball.z]);
        let ev = step_ball_from(&mut self.ball, from, BALL_DT, params, football_court());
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
            return Some(Goal {
                target: None,
                side,
                by,
                reason,
                points: None,
            });
        }

        let before = [self.ball.x, self.ball.y, self.ball.z];
        for player in players {
            if self.can_touch(player.team) && dribble(&mut self.ball, player, params.radius) {
                self.touched(player);
                self.pushed_from = Some(before);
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
            self.pushed_from = None;
            self.touched(who);
            return Ok(());
        }
        Err("out_of_reach")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::FRAC_PI_2;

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
            jumped: false,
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

    #[test]
    fn dribbled_ball_is_swept_through_line_and_net_next_step() {
        let tiger = |x| PlayerView {
            id: "t",
            n: 1,
            x,
            z: 0.,
            vx: 2.,
            vz: 0.,
            team: 2,
            jumped: false,
        };
        let open = |x| Football {
            freeze: 0,
            phase: Phase::Open,
            ball: Ball { x, ..centre_ball() },
            ..Football::default()
        };
        // 推過門線：下一步算進球。
        let mut f = open(12.45);
        assert!(f.step(&[tiger(12.2)]).is_none());
        assert!(f.ball.x > GOAL_X);
        let goal = f.step(&[]).unwrap();
        assert_eq!(
            (goal.side, goal.reason, goal.by.as_deref()),
            (1, "goal", Some("t"))
        );
        // 推不穿背網。
        let mut f = open(13.3);
        f.step(&[tiger(13.1)]);
        assert!(f.ball.x > 13.5);
        f.step(&[]);
        assert!(f.ball.x <= 13.5 - football_params().radius);
    }
}
