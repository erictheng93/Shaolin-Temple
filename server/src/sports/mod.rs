//! 演武場比賽。足球以固定步長推進，時限則依伺服器時鐘。
pub(crate) mod court;
mod football;

use crate::{ball::ball_at_rest, protocol::ServerMessage};
use court::football_params;
use football::Football;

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
}

#[derive(Debug, Default)]
pub struct Match {
    football: Option<Football>,
    layout: u8,
    score: [u8; 2],
    ends_at: u64,
    last_online: u64,
    // 單位為 1/60 毫秒，每 1000 單位恰好一步，不累積浮點誤差。
    sim_time: u64,
    steps: u32,
}

impl Match {
    pub fn on(&self) -> bool {
        self.football.is_some()
    }

    fn state(&self, winner: Option<u8>) -> ServerMessage {
        ServerMessage::Match {
            on: self.on(),
            layout: self.layout,
            score: self.score,
            ends_at: self.on().then_some(self.ends_at),
            winner,
        }
    }

    pub fn message(&self) -> ServerMessage {
        self.state(None)
    }

    pub fn start(&mut self, layout: u8, now: u64) -> Option<ServerMessage> {
        if self.on() || layout != 1 {
            return None;
        }
        *self = Self {
            football: Some(Football::default()),
            layout,
            score: [0, 0],
            ends_at: now.saturating_add(300_000),
            last_online: now,
            sim_time: now.saturating_mul(60),
            steps: 0,
        };
        Some(self.message())
    }

    pub fn stop(&mut self, winner: Option<u8>) -> Option<ServerMessage> {
        self.football.take()?;
        Some(self.state(winner))
    }

    pub fn action(&mut self, who: &PlayerView, action: &str, dir: f64) -> Result<(), &'static str> {
        self.football
            .as_mut()
            .ok_or("no_match")?
            .action(who, action, dir)
    }

    pub fn tick(
        &mut self,
        now: u64,
        players: &[PlayerView],
        arena_online: usize,
    ) -> (Vec<ServerMessage>, bool) {
        let mut msgs = Vec::new();
        let Some(football) = self.football.as_mut() else {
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
            if let Some(goal) = football.step(players) {
                let side = goal.side as usize;
                self.score[side] = self.score[side].saturating_add(1);
                msgs.push(ServerMessage::Score {
                    score: self.score,
                    side: goal.side,
                    by: goal.by,
                    reason: goal.reason.into(),
                    target: None,
                });
                if self.score[side] >= 5 {
                    msgs.extend(self.stop(Some(goal.side)));
                    return (msgs, false);
                }
            }
            let quiet = football.frozen() || ball_at_rest(&football.ball, football_params());
            send_balls |= self.steps == 1 || self.steps.is_multiple_of(if quiet { 30 } else { 2 });
        }
        if now >= self.ends_at {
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
            balls: self.football.iter().map(Football::snapshot).collect(),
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
        }
    }

    #[test]
    fn cap_catch_up_and_discard_excess_time() {
        let mut m = started();
        for i in 1..=9 {
            m.tick(T0 + i * 1000, &[], 1);
        }
        assert!(m.football.as_ref().unwrap().frozen());
        assert_eq!(m.steps, 54);
        m.tick(T0 + 10_000, &[], 1);
        assert!(!m.football.as_ref().unwrap().frozen());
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
