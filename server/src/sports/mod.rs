//! 演武場比賽。球體以固定步長推進，時限則依伺服器時鐘。
mod badminton;
mod basketball;
use basketball::Basketball;
pub(crate) mod court;
mod dodgeball;
mod football;
use dodgeball::{Dodgeball, RoundState};
mod volleyball;

use crate::{
    ball::{Ball, BallParams, ball_at_rest},
    protocol::{BallState, ServerMessage},
};
use badminton::Badminton;
use court::{
    basketball_params, dodgeball_params, football_params, shuttle_params, volleyball_params,
};
use football::Football;
use volleyball::Volleyball;

#[derive(Debug)]
#[cfg_attr(test, derive(serde::Deserialize))]
pub struct PlayerView<'a> {
    pub id: &'a str,
    pub n: u8,
    pub x: f64,
    pub z: f64,
    pub vx: f64,
    pub vz: f64,
    pub team: u8,
    #[cfg_attr(test, serde(default))]
    pub jumped: bool,
}

#[derive(Debug)]
pub(super) struct Goal {
    pub side: u8,
    pub by: Option<String>,
    pub reason: &'static str,
    pub points: Option<u8>,
    pub target: Option<String>,
}

#[derive(Debug)]
enum Outcome {
    Score(Goal),
    Round(RoundState),
    End(u8),
    Hold { id: String, item: u8 },
}

#[derive(Debug)]
enum Sport<R = fn() -> f64> {
    Basketball(Basketball<R>),
    Football(Football),
    Dodgeball(Box<Dodgeball>),
    Badminton(Badminton),
    Volleyball(Volleyball),
}

impl<R: FnMut() -> f64> Sport<R> {
    fn for_layout(layout: u8, random: R) -> Option<(Self, u64)> {
        Some(match layout {
            1 => (Self::Football(Football::default()), 300_000),
            2 => (Self::Badminton(Badminton::default()), 600_000),
            3 => (Self::Basketball(Basketball::new(random)), 600_000),
            4 => (Self::Volleyball(Volleyball::default()), 600_000),
            5 => (Self::Dodgeball(Box::default()), 0),
            _ => return None,
        })
    }
    fn target(&self) -> u8 {
        match self {
            Self::Basketball(_) => 30,
            Self::Football(_) => 5,
            Self::Dodgeball(_) => 0,
            Self::Badminton(_) => 21,
            Self::Volleyball(_) => 25,
        }
    }

    fn ball_count(&self) -> usize {
        if let Self::Dodgeball(d) = self {
            d.balls.len()
        } else {
            1
        }
    }

    fn ball(&self, id: usize) -> (&Ball, bool, u8, &BallParams) {
        match self {
            Self::Basketball(b) => (&b.ball, false, b.holder_n(), basketball_params()),
            Self::Football(f) => (&f.ball, f.frozen(), 0xff, football_params()),
            Self::Badminton(b) => (&b.ball, b.frozen(), 0xff, shuttle_params()),
            Self::Volleyball(v) => (&v.ball, v.frozen(), 0xff, volleyball_params()),
            Self::Dodgeball(d) => {
                let b = &d.balls[id];
                (&b.ball, false, b.holder_n(), dodgeball_params())
            }
        }
    }

    fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        match self {
            Self::Basketball(b) => b.action(who, action, dir),
            Self::Dodgeball(d) => d.action(who, action, dir),
            Self::Football(f) => f.action(who, action, dir),
            Self::Badminton(b) => b.action(who, action, dir),
            Self::Volleyball(v) => v.action(who, action, dir),
        }
    }
    fn step(&mut self, players: &[PlayerView]) -> Vec<Outcome> {
        match self {
            Self::Basketball(b) => b.step(players),
            Self::Dodgeball(d) => d.step(players),
            Self::Football(f) => f.step(players).map(Outcome::Score).into_iter().collect(),
            Self::Badminton(b) => b.step(players),
            Self::Volleyball(v) => v.step(players),
        }
    }
    fn snapshot(&self, id: usize) -> BallState {
        let (b, frozen, holder, _) = self.ball(id);
        BallState {
            id: id as u8,
            holder,
            frozen,
            x: b.x,
            y: b.y,
            z: b.z,
            vx: b.vx,
            vy: b.vy,
            vz: b.vz,
        }
    }
}

/// 發球與錐形範圍內的擊球，朝對方半場中心修正三成。
fn assist_aim(fx: f64, fz: f64, dx: f64, dz: f64, serving: bool) -> (f64, f64) {
    let distance = (dx * dx + dz * dz).sqrt();
    if distance <= 1e-9 {
        return (fx, fz);
    }
    let (tx, tz) = (dx / distance, dz / distance);
    if !serving && fx * tx + fz * tz < 0.5 {
        return (fx, fz);
    }
    let (x, z) = (fx * 0.7 + tx * 0.3, fz * 0.7 + tz * 0.3);
    let length = (x * x + z * z).sqrt();
    (x / length, z / length)
}

#[derive(Debug, Default)]
pub struct Match {
    sport: Option<Sport>,
    layout: u8,
    score: [u8; 2],
    ends_at: Option<u64>,
    last_online: u64,
    // 單位為 1/60 毫秒，每 1000 單位恰好一步，不累積浮點誤差。
    sim_time: u64,
    steps: u32,
}

impl Match {
    pub fn on(&self) -> bool {
        self.sport.is_some()
    }

    fn state(&self, winner: Option<u8>) -> ServerMessage {
        ServerMessage::Match {
            on: self.on(),
            layout: self.layout,
            score: self.score,
            ends_at: self.ends_at.filter(|_| self.on()),
            winner,
        }
    }

    pub fn message(&self) -> ServerMessage {
        self.state(None)
    }

    pub fn start_error(layout: u8, players: &[PlayerView]) -> Option<&'static str> {
        (layout == 5 && !Dodgeball::ready(players)).then_some("need_teams")
    }

    pub fn round_message(&self, now: u64) -> Option<ServerMessage> {
        match self.sport.as_ref()? {
            Sport::Dodgeball(d) => Some(d.round().message(now)),
            _ => None,
        }
    }

    pub fn start(&mut self, layout: u8, now: u64) -> Option<ServerMessage> {
        if self.on() {
            return None;
        }
        let (sport, duration) = Sport::for_layout(layout, rand::random::<f64> as fn() -> f64)?;
        *self = Self {
            sport: Some(sport),
            layout,
            score: [0, 0],
            ends_at: (duration != 0).then(|| now.saturating_add(duration)),
            last_online: now,
            sim_time: now.saturating_mul(60),
            steps: 0,
        };
        Some(self.message())
    }

    pub fn stop(&mut self, winner: Option<u8>) -> Option<ServerMessage> {
        self.sport.take()?;
        Some(self.state(winner))
    }

    pub fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        self.sport
            .as_mut()
            .ok_or("no_match")?
            .action(who, action, dir)
    }

    pub fn remove_player(&mut self, id: &str) {
        match &mut self.sport {
            Some(Sport::Badminton(sport)) => sport.remove_player(id),
            Some(Sport::Basketball(sport)) => sport.remove_player(id),
            Some(Sport::Dodgeball(sport)) => sport.remove_player(id),
            _ => {}
        }
    }

    pub fn tick(
        &mut self,
        now: u64,
        players: &[PlayerView],
        arena_online: usize,
    ) -> (Vec<ServerMessage>, bool) {
        let mut msgs = Vec::new();
        let Some(sport) = self.sport.as_mut() else {
            return (msgs, false);
        };
        if arena_online > 0 {
            self.last_online = now;
        } else if now.saturating_sub(self.last_online) >= 120_000 {
            msgs.extend(self.stop(None));
            return (msgs, false);
        }
        let clock = now.saturating_mul(60);
        let mut due = clock.saturating_sub(self.sim_time) / 1000;
        if due > 6 {
            due = 6;
            self.sim_time = clock - due * 1000;
        }
        let mut send_balls = false;
        for _ in 0..due {
            self.sim_time += 1000;
            self.steps += 1;
            for outcome in sport.step(players) {
                let goal = match outcome {
                    Outcome::Score(goal) => goal,
                    Outcome::Round(round) => {
                        msgs.push(round.message(now));
                        continue;
                    }
                    Outcome::End(winner) => {
                        msgs.extend(self.stop(Some(winner)));
                        return (msgs, false);
                    }

                    Outcome::Hold { id, item } => {
                        msgs.push(ServerMessage::Hold { id, item });
                        continue;
                    }
                };
                let side = goal.side as usize;
                self.score[side] = self.score[side].saturating_add(goal.points.unwrap_or(1));
                msgs.push(ServerMessage::Score {
                    score: self.score,
                    side: goal.side,
                    by: goal.by,
                    reason: goal.reason.into(),
                    target: goal.target,
                });
                if sport.target() != 0 && self.score[side] >= sport.target() {
                    msgs.extend(self.stop(Some(goal.side)));
                    return (msgs, false);
                }
            }
            let quiet = (0..sport.ball_count()).all(|id| {
                let (ball, frozen, holder, params) = sport.ball(id);
                frozen || holder != 0xff || ball_at_rest(ball, params)
            });
            send_balls |= self.steps == 1 || self.steps.is_multiple_of(if quiet { 30 } else { 2 });
        }
        if self.ends_at.is_some_and(|end| now >= end) {
            let winner = match self.score[0].cmp(&self.score[1]) {
                std::cmp::Ordering::Greater => 0,
                std::cmp::Ordering::Less => 1,
                std::cmp::Ordering::Equal => 2,
            };
            msgs.extend(self.stop(Some(winner)));
            return (msgs, false);
        }
        (msgs, send_balls)
    }

    pub fn frame(&self, now: u64) -> ServerMessage {
        ServerMessage::Balls {
            server_now: now,
            balls: self
                .sport
                .iter()
                .flat_map(|s| (0..s.ball_count()).map(|id| s.snapshot(id)))
                .collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::FRAC_PI_2;

    const T0: u64 = 1_794_787_200_000;

    fn started() -> Match {
        let mut m = Match::default();
        assert!(m.start(0, T0).is_none());
        assert!(
            matches!(m.start(1, T0), Some(ServerMessage::Match { on: true, layout: 1, score: [0, 0], ends_at: Some(t), winner: None }) if t == T0 + 300_000)
        );
        assert!(m.start(1, T0 + 1).is_none());
        m
    }

    fn dragon() -> PlayerView<'static> {
        PlayerView {
            id: "d",
            n: 0,
            x: 0.8,
            z: 0.,
            vx: 0.,
            vz: 0.,
            team: 1,
            jumped: false,
        }
    }

    #[test]
    fn dodgeball_start_round_and_both_ball_frame_cadence() {
        let players = [
            PlayerView {
                x: 7.5,
                n: 3,
                ..dragon()
            },
            PlayerView {
                id: "ally",
                x: -7.5,
                n: 7,
                ..dragon()
            },
            PlayerView {
                id: "t",
                team: 2,
                ..dragon()
            },
        ];
        assert_eq!(Match::start_error(5, &players[..2]), Some("need_teams"));
        assert_eq!(Match::start_error(5, &players), None);
        assert_eq!(Match::start_error(4, &[]), None);
        let mut m = Match::default();
        assert!(m.round_message(T0).is_none());
        assert!(matches!(
            m.start(5, T0),
            Some(ServerMessage::Match { ends_at: None, .. })
        ));
        assert!(
            matches!(m.round_message(T0),Some(ServerMessage::Round{at:T0,countdown_ends_at:Some(t),..}) if t==T0+3000)
        );
        for p in &players[..2] {
            m.action(p, "grab", 0.).unwrap();
        }
        let (_, send) = m.tick(T0 + 17, &players, 3);
        assert!(send);
        assert!(
            matches!(m.frame(T0+17),ServerMessage::Balls{balls,..} if balls.len()==2 && (balls[0].id,balls[0].holder,balls[1].id,balls[1].holder)==(0,3,1,7))
        );
        assert!(!m.tick(T0 + 34, &players, 3).1);
        assert!(
            matches!(m.round_message(T0+34),Some(ServerMessage::Round{countdown_ends_at:Some(t),..}) if t==T0+34+2966)
        );
        m.action(&players[1], "shoot", 0.).unwrap();
        assert!(!m.tick(T0 + 50, &players, 3).1);
        assert!(m.tick(T0 + 67, &players, 3).1);
        assert!(m.tick(T0 + 900_000, &players, 3).0.is_empty());
        assert!(m.on());
        let (msgs, send) = m.tick(T0 + 1_020_000, &[], 0);
        assert!(!send);
        assert!(matches!(
            msgs.as_slice(),
            [ServerMessage::Match {
                on: false,
                winner: None,
                ..
            }]
        ));
    }

    #[test]
    fn final_dodgeball_hit_announces_score_round_then_winner() {
        let players = [
            PlayerView { x: 7.5, ..dragon() },
            PlayerView {
                id: "t",
                team: 2,
                n: 1,
                x: -7.5,
                ..dragon()
            },
        ];
        let mut m = Match::default();
        m.start(5, T0).unwrap();
        for step in 1u64..6000 {
            let now = T0 + (step * 1000).div_ceil(60);
            let (msgs, send) = m.tick(now, &players, 2);
            if !m.on() {
                assert!(!send);
                assert!(
                    matches!(msgs.as_slice(),[ServerMessage::Score{score:[10,10],side:1,target:Some(id),by:None,..},ServerMessage::Round{at,data,countdown_ends_at:None},ServerMessage::Match{on:false,winner:Some(2),ends_at:None,..}] if id=="d" && *at==now && data.no==2 && data.goals==[Some(10);2] && data.times[0].is_some() && data.times[0]==data.times[1])
                );
                assert!(m.round_message(now).is_none());
                return;
            }
        }
        panic!("兩輪躲避球未結束");
    }

    #[test]
    fn cap_catch_up_and_discard_excess_time() {
        let mut m = started();
        for i in 1..=9 {
            m.tick(T0 + i * 1000, &[], 1);
        }
        assert!(m.sport.as_ref().unwrap().snapshot(0).frozen);
        assert_eq!(m.steps, 54);
        m.tick(T0 + 10_000, &[], 1);
        assert!(!m.sport.as_ref().unwrap().snapshot(0).frozen);
        m.tick(T0 + 10_016, &[], 1);
        assert_eq!(m.steps, 60);
    }

    #[test]
    fn first_quiet_and_moving_frame_cadences() {
        let mut m = started();
        for step in 1u64..=60 {
            let (_, send) = m.tick(T0 + (step * 1000).div_ceil(60), &[], 1);
            assert_eq!(send, matches!(step, 1 | 30 | 60));
        }
        m.action(&dragon(), "kick", -FRAC_PI_2).unwrap();
        for step in 61u64..=80 {
            let (_, send) = m.tick(T0 + (step * 1000).div_ceil(60), &[], 1);
            assert_eq!(send, step.is_multiple_of(2));
        }
    }

    #[test]
    fn timeout_uses_score_and_ties_and_empty_arena_has_no_winner() {
        for (score, winner) in [([0, 0], 2), ([1, 0], 0), ([0, 1], 1)] {
            let mut m = started();
            m.score = score;
            assert!(m.tick(T0 + 299_999, &[], 1).0.is_empty());
            let (msgs, send) = m.tick(T0 + 300_000, &[], 1);
            assert!(!send);
            assert!(
                matches!(msgs.as_slice(), [ServerMessage::Match { on: false, ends_at: None, winner: Some(w), .. }] if *w == winner)
            );
        }
        let mut m = started();
        m.tick(T0 + 100_000, &[], 1);
        assert!(m.tick(T0 + 219_999, &[], 0).0.is_empty());
        let (msgs, send) = m.tick(T0 + 220_000, &[], 0);
        assert!(!send);
        assert!(matches!(
            msgs.as_slice(),
            [ServerMessage::Match {
                on: false,
                winner: None,
                ..
            }]
        ));
    }

    #[test]
    fn basketball_held_frames_and_winning_baskets() {
        for (x, points) in [(-9., 2), (0., 3)] {
            let mut game = Match::default();
            assert!(
                matches!(game.start(3,T0), Some(ServerMessage::Match {ends_at:Some(t), ..}) if t == T0 + 600_000)
            );
            game.sport = Some(Sport::Basketball(Basketball::new(|| 0.5)));
            game.score = [28, 0];
            let mut p = dragon();
            game.action(&p, "grab", 0.).unwrap();
            p.x = x;
            for step in 1u64..=30 {
                let (_, send) =
                    game.tick(T0 + (step * 1000).div_ceil(60), std::slice::from_ref(&p), 1);
                assert_eq!(send, step == 1 || step == 30);
            }
            assert!(
                matches!(game.frame(T0+500),ServerMessage::Balls {balls,..} if balls.len()==1 && balls[0].holder==p.n && !balls[0].frozen && balls[0].x==x)
            );
            game.action(&p, "shoot", -FRAC_PI_2).unwrap();
            for step in 31u64..180 {
                let (msgs, _) =
                    game.tick(T0 + (step * 1000).div_ceil(60), std::slice::from_ref(&p), 1);
                if !game.on() {
                    assert!(
                        matches!(msgs.as_slice(), [ServerMessage::Score{score,..}, ServerMessage::Match {winner:Some(0),..}] if *score==[28+points,0])
                    );
                    break;
                }
            }
            assert!(!game.on());
        }
    }

    #[test]
    fn volleyball_ends_on_the_twenty_fifth_point() {
        let mut game = Match::default();
        game.start(4, T0).unwrap();
        game.score = [23, 24];
        let server = PlayerView { x: 8.5, ..dragon() };
        for step in 1u64..600 {
            if game.sport.as_ref().unwrap().snapshot(0).frozen {
                game.action(&server, "hit", -FRAC_PI_2).unwrap();
            }
            let (messages, _) = game.tick(
                T0 + (step * 1000).div_ceil(60),
                std::slice::from_ref(&server),
                1,
            );
            match messages.as_slice() {
                []
                | [
                    ServerMessage::Score {
                        score: [24, 24], ..
                    },
                ] => (),
                [
                    ServerMessage::Score {
                        score: [25, 24], ..
                    },
                    ServerMessage::Match {
                        on: false,
                        winner: Some(0),
                        ..
                    },
                ] => return,
                _ => panic!("非預期的排球比分 {messages:?}"),
            }
        }
        panic!("排球比賽未結束");
    }

    #[test]
    fn badminton_runs_to_twenty_one_and_reports_racket_on_next_step() {
        let mut m = Match::default();
        assert!(matches!(m.start(2, T0), Some(ServerMessage::Match {
            layout: 2, ends_at: Some(t), .. }) if t == T0 + 600_000));
        let mut player = PlayerView {
            x: 3.5,
            z: 4.6,
            ..dragon()
        };
        m.action(&player, "grab", 0.).unwrap();
        let (messages, send) = m.tick(T0 + 17, std::slice::from_ref(&player), 1);
        assert!(send);
        assert!(matches!(messages.as_slice(), [ServerMessage::Hold { id, item: 1 }] if id == "d"));
        player.z = 0.;
        let mut points = 0;
        for step in 2u64..6000 {
            if m.sport.as_ref().unwrap().snapshot(0).frozen {
                m.action(&player, "hit", -FRAC_PI_2).unwrap();
            }
            let (messages, _) = m.tick(
                T0 + (step * 1000).div_ceil(60),
                std::slice::from_ref(&player),
                1,
            );
            for message in messages {
                match message {
                    ServerMessage::Score { score, side: 0, .. } => {
                        points += 1;
                        assert_eq!(score, [points, 0]);
                    }
                    ServerMessage::Match {
                        on: false,
                        winner: Some(0),
                        score: [21, 0],
                        ..
                    } => {
                        assert_eq!(points, 21);
                        return;
                    }
                    _ => panic!("非預期的羽球訊息"),
                }
            }
        }
        panic!("羽球比賽未結束");
    }

    #[test]
    fn fifth_goal_precedes_match_end_and_finishes_simulation() {
        let mut m = started();
        let player = dragon();
        let mut scores = Vec::new();
        for step in 1u64..=12000 {
            let _ = m.action(&player, "kick", -FRAC_PI_2);
            let (msgs, send) = m.tick(
                T0 + (step * 1000).div_ceil(60),
                std::slice::from_ref(&player),
                1,
            );
            for msg in msgs {
                match msg {
                    ServerMessage::Score {
                        score,
                        by,
                        side: 0,
                        reason,
                        ..
                    } => {
                        assert_eq!(by.as_deref(), Some("d"));
                        assert_eq!(reason, "goal");
                        scores.push(score);
                    }
                    ServerMessage::Match {
                        on: false,
                        score: [5, 0],
                        winner: Some(0),
                        ends_at: None,
                        ..
                    } => {
                        assert_eq!(scores, [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
                        assert!(!send);
                        assert!(!m.on());
                        assert_eq!(m.action(&player, "kick", 0.), Err("no_match"));
                        assert!(!m.tick(T0 + 300_000, &[], 1).1);
                        return;
                    }
                    _ => panic!("非預期的比賽訊息"),
                }
            }
        }
        panic!("比賽未結束");
    }
}

#[cfg(test)]
mod replay_tests;
