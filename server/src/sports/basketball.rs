//! 籃球規則與 basketball.ts 共用重播資料。亂數只在抄球與投籃時取用。
use super::{
    Goal, Outcome, PlayerView,
    court::{HOOP_X, HOOP_Y, basketball_court, basketball_params},
};
use crate::ball::{BALL_DT, Ball, step_ball};

#[derive(Debug)]
enum Phase {
    Tipoff(u16),
    Open,
    Dead(u16),
}

#[derive(Debug)]
struct Holder {
    id: String,
    team: u8,
    n: u8,
}
#[derive(Debug)]
struct Shooter {
    id: String,
    team: u8,
    points: u8,
}

#[derive(Debug)]
pub(super) struct Basketball<R> {
    pub ball: Ball,
    phase: Phase,
    holder: Option<Holder>,
    held_steps: u16,
    guard: u16,
    shooter: Option<Shooter>,
    high_steps: u16,
    queued: Vec<Outcome>,
    random: R,
}

fn centre_ball() -> Ball {
    Ball {
        y: basketball_params().radius,
        ..Ball::default()
    }
}

fn shot_for(d: f64, y: f64) -> (f64, f64) {
    let g = basketball_params().gravity;
    let apex = 3.5 + 0.2 * d;
    let v = (2. * g * (apex - y)).sqrt();
    let t = v / g + (2. * (apex - HOOP_Y) / g).sqrt();
    (
        (d / t) * (1.059 - 0.015 * (y - 2.1) + 0.0016 * d + 0.0002 * d * d),
        v,
    )
}

fn is_three(x: f64, z: f64, hoop_x: f64) -> bool {
    let dx = x - hoop_x;
    // 往場中的距離不到弧與底角直線的交點時，三分線是 |z| = 6.6 的直線，不看弧。
    let along = if hoop_x > 0. { -dx } else { dx };
    z.abs() > 6.6
        || (along > (6.75f64 * 6.75 - 6.6 * 6.6).sqrt() && (dx * dx + z * z).sqrt() > 6.75)
}

fn held_ball(who: &PlayerView) -> Ball {
    Ball {
        x: who.x,
        y: 0.9,
        z: who.z,
        vx: who.vx,
        vy: 0.,
        vz: who.vz,
    }
}

impl<R: FnMut() -> f64> Basketball<R> {
    pub fn new(random: R) -> Self {
        Self {
            ball: centre_ball(),
            phase: Phase::Tipoff(480),
            holder: None,
            held_steps: 0,
            guard: 0,
            shooter: None,
            high_steps: 0,
            queued: vec![],
            random,
        }
    }

    pub fn holder_n(&self) -> u8 {
        self.holder.as_ref().map_or(0xff, |h| h.n)
    }

    // 同一步內重連或重新進場時，新連線可能沿用原 id。
    pub(super) fn remove_player(&mut self, id: &str) {
        if self.holder.as_ref().is_some_and(|h| h.id == id) {
            self.drop_ball();
        }
        self.queued
            .retain(|event| !matches!(event, Outcome::Hold { id: who, .. } if who == id));
    }

    fn reset(&mut self) {
        self.ball = centre_ball();
        self.phase = Phase::Open;
        self.shooter = None;
        self.high_steps = 0;
    }

    fn take(&mut self, who: &PlayerView) {
        self.holder = Some(Holder {
            id: who.id.to_owned(),
            team: who.team,
            n: who.n,
        });
        self.held_steps = 0;
        self.guard = 0;
        self.shooter = None;
        self.ball = held_ball(who);
        self.queued.push(Outcome::Hold {
            id: who.id.to_owned(),
            item: 2,
        });
    }

    fn drop_ball(&mut self) {
        self.holder = None;
        let b = &mut self.ball;
        let d = (b.x * b.x + b.z * b.z).sqrt();
        (b.vx, b.vz) = if d < 1e-9 {
            (1., 0.)
        } else {
            (-b.x / d, -b.z / d)
        };
        b.vy = 0.;
        self.high_steps = 0;
    }

    pub fn step(&mut self, players: &[PlayerView]) -> Vec<Outcome> {
        let mut out = std::mem::take(&mut self.queued);
        if let Phase::Tipoff(left) = &mut self.phase {
            *left -= 1;
            if *left == 0 {
                self.phase = Phase::Open;
            }
        }
        self.guard = self.guard.saturating_sub(1);
        if let Some(h) = &self.holder {
            if let Some(p) = players.iter().find(|p| p.id == h.id) {
                self.held_steps += 1;
                // 換隊了（抄球依持球者的隊伍判斷），或拿太久。
                if p.team != h.team || self.held_steps >= 600 {
                    out.push(Outcome::Hold {
                        id: h.id.clone(),
                        item: 0,
                    });
                    self.drop_ball();
                } else {
                    self.ball = held_ball(p);
                }
            } else {
                self.drop_ball();
            }
            return out;
        }
        let ev = step_ball(
            &mut self.ball,
            BALL_DT,
            basketball_params(),
            basketball_court(),
        );
        if let Phase::Dead(left) = &mut self.phase {
            *left -= 1;
            if *left == 0 {
                self.reset();
            }
        } else if let Some(ring) = ev.ring_down {
            let side = u8::from(ring == 0);
            if let Some(shooter) = self.shooter.take().filter(|s| s.team == side + 1) {
                out.push(Outcome::Score(Goal {
                    target: None,
                    side,
                    by: Some(shooter.id),
                    reason: if shooter.points == 3 {
                        "basket3"
                    } else {
                        "basket2"
                    },
                    points: Some(shooter.points),
                }));
            }
            self.phase = Phase::Dead(150);
        } else if self.ball.y < 1.6 {
            self.high_steps = 0;
        } else {
            self.high_steps += 1;
            if self.high_steps >= 300 {
                self.reset();
            }
        }
        out
    }

    pub fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        match action {
            "grab" | "shoot" if !matches!(who.team, 1 | 2) => Err("no_team"),
            "grab" => self.grab(who),
            "shoot" => self.shoot(who, dir),
            _ => Err("wrong_sport"),
        }
    }

    fn grab(&mut self, who: &PlayerView) -> Result<(), &'static str> {
        if matches!(self.phase, Phase::Dead(_)) {
            return Err("out_of_reach");
        }
        let dx = self.ball.x - who.x;
        let dz = self.ball.z - who.z;
        let d = (dx * dx + dz * dz).sqrt();
        if let Some(h) = &self.holder {
            if h.id == who.id || h.team == who.team || d > 1. {
                return Err("out_of_reach");
            }
            if self.guard > 0 || (self.random)() >= 0.4 {
                return Err("missed");
            }
            self.queued.push(Outcome::Hold {
                id: h.id.clone(),
                item: 0,
            });
            self.take(who);
            self.guard = 90;
        } else {
            if (matches!(self.phase, Phase::Tipoff(_)) && who.team != 1)
                || d > 1.2
                || self.ball.y >= 1.6
            {
                return Err("out_of_reach");
            }
            self.take(who);
            self.phase = Phase::Open;
        }
        Ok(())
    }

    fn shoot(&mut self, who: &PlayerView, dir: f64) -> Result<(), &'static str> {
        if self.holder.as_ref().is_none_or(|h| h.id != who.id) {
            return Err("no_ball");
        }
        self.holder = None;
        self.high_steps = 0;
        self.queued.push(Outcome::Hold {
            id: who.id.to_owned(),
            item: 0,
        });

        let (mut fx, mut fz) = dir.sin_cos();
        let mut x = who.x + fx * 0.3;
        let mut z = who.z + fz * 0.3;
        let hoop_x = if who.team == 1 { -HOOP_X } else { HOOP_X };
        let (tx, tz) = (hoop_x - x, -z);
        let mut d = (tx * tx + tz * tz).sqrt();
        if d < 1e-9 || (fx * tx + fz * tz) / d < 0.5 {
            self.shooter = None;
            self.ball = Ball {
                x,
                y: 1.2,
                z,
                vx: fx * 9.,
                vy: 2.,
                vz: fz * 9.,
            };
            return Ok(());
        }
        let (ux, uz) = (tx / d, tz / d);
        if d < 0.8 {
            x = hoop_x - ux * 0.8;
            z = -uz * 0.8;
            d = 0.8;
        }
        let y = if who.jumped { 2.5 } else { 2.1 };
        let (h, v) = shot_for(d, y);
        let mut sigma = 0.021 + 0.0005 * d;
        if (who.vx * who.vx + who.vz * who.vz).sqrt() < 0.1 {
            sigma *= 0.7;
        }
        if who.jumped {
            sigma *= 0.85;
        }
        let mut error = || ((self.random)() + (self.random)() - 1.) * 2.449489742783178 * sigma;
        let turn = error();
        let power = 1. + error();
        fx = ux - turn * uz;
        fz = uz + turn * ux;
        let fd = (fx * fx + fz * fz).sqrt();
        self.ball = Ball {
            x,
            y,
            z,
            vx: (fx / fd) * h * power,
            vy: v * power,
            vz: (fz / fd) * h * power,
        };
        self.shooter = Some(Shooter {
            id: who.id.to_owned(),
            team: who.team,
            points: if is_three(who.x, who.z, hoop_x) { 3 } else { 2 },
        });
        Ok(())
    }
}

#[cfg(test)]
impl super::Match {
    pub(crate) fn set_basketball_random(&mut self, random: fn() -> f64) {
        let Some(super::Sport::Basketball(game)) = &mut self.sport else {
            panic!("尚未開始籃球比賽")
        };
        game.random = random;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::f64::consts::FRAC_PI_2;

    #[test]
    fn only_eligible_steals_and_shots_draw_random_numbers() {
        let count = Cell::new(0);
        let mut game = Basketball::new(|| {
            count.set(count.get() + 1);
            0.2
        });
        let a = PlayerView {
            id: "a",
            team: 1,
            x: 1.2,
            z: 0.,
            n: 0,
            vx: 0.,
            vz: 0.,
            jumped: false,
        };
        let b = PlayerView {
            id: "b",
            team: 2,
            n: 1,
            x: 0.2,
            ..a
        };
        game.action(&a, "grab", 0.).unwrap();
        assert_eq!(game.action(&a, "grab", 0.), Err("out_of_reach"));
        assert_eq!(count.get(), 0);
        game.action(&b, "grab", 0.).unwrap();
        assert_eq!(game.action(&a, "grab", 0.), Err("missed"));
        game.action(&b, "shoot", 0.).unwrap(); // 側向傳球
        assert_eq!(count.get(), 1);
        game.action(&b, "grab", 0.).unwrap();
        game.action(&b, "shoot", FRAC_PI_2).unwrap();
        assert_eq!(count.get(), 5);
    }

    #[test]
    fn holder_switching_team_drops_the_ball() {
        let mut game = Basketball::new(|| 0.1);
        let mut a = PlayerView {
            id: "a",
            team: 1,
            x: 0.5,
            z: 0.,
            n: 0,
            vx: 0.,
            vz: 0.,
            jumped: false,
        };
        game.action(&a, "grab", 0.).unwrap();
        game.step(std::slice::from_ref(&a));
        a.team = 2;
        assert!(
            matches!(game.step(std::slice::from_ref(&a)).as_slice(), [Outcome::Hold { id, item: 0 }] if id == "a")
        );
        assert_eq!(game.holder_n(), 0xff);
    }

    #[test]
    fn corner_threes_follow_the_straight_line() {
        let at = (6.75f64 * 6.75 - 6.6 * 6.6).sqrt();
        for s in [1., -1.] {
            let hx = s * HOOP_X;
            assert!(!is_three(s * 14., 6.59, hx));
            assert!(!is_three(s * 14., -6.59, hx));
            assert!(is_three(hx - s * (at + 0.1), 6.59, hx));
            assert!(is_three(hx - s, 6.61, hx));
            assert!(!is_three(hx - s * 6.75, 0., hx));
        }
    }

    #[test]
    fn uncredited_baskets_still_start_dead_time() {
        for shooter in [
            None,
            Some(Shooter {
                id: "dragon".into(),
                team: 1,
                points: 3,
            }),
        ] {
            let mut game = Basketball::new(|| 0.5);
            game.shooter = shooter;
            let above_ring = Ball {
                x: HOOP_X,
                y: HOOP_Y + 0.001,
                vy: -1.,
                ..Ball::default()
            };
            game.ball = above_ring;
            assert!(game.step(&[]).is_empty());
            assert!(matches!(game.phase, Phase::Dead(150)));
            game.ball = above_ring;
            assert!(game.step(&[]).is_empty());
            assert!(matches!(game.phase, Phase::Dead(149)));
        }
    }
}
