use super::*;
use crate::sports::PlayerView;

impl Player {
    pub(super) fn track_velocity(&mut self, x: f64, z: f64, moving: bool, now: Instant) {
        let dt = now
            .saturating_duration_since(self.last_pos_msg)
            .as_secs_f64();
        let previous = self.sport_position.replace((x, z));
        if !moving || dt > 0.3 || previous.is_none() {
            self.velocity = (0., 0.);
        } else if dt >= 0.02
            && let Some((px, pz)) = previous
        {
            let vx = (x - px) / dt;
            let vz = (z - pz) / dt;
            let scale = 4.0 / vx.hypot(vz).max(4.0);
            self.velocity = (vx * scale, vz * scale);
        }
    }

    pub(super) fn sport_view(&self, now: Instant) -> PlayerView<'_> {
        let age = now
            .saturating_duration_since(self.last_pos_msg)
            .as_secs_f64();
        let (vx, vz) = if age <= 0.3 { self.velocity } else { (0., 0.) };
        PlayerView {
            id: &self.id,
            n: self.n,
            team: self.team,
            jumped: self
                .jumped_at
                .is_some_and(|at| now.duration_since(at) <= Duration::from_millis(650)),
            x: self.x + vx * age.min(0.15),
            z: self.z + vz * age.min(0.15),
            vx,
            vz,
        }
    }
}

impl Room {
    pub(super) fn clear_sport_equipment_and_team(&mut self, id: &str, now: Instant) {
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        if p.team != 0 {
            p.team = 0;
            self.broadcast(
                ServerMessage::Team {
                    id: id.into(),
                    team: 0,
                },
                now,
                |_| true,
            );
        }
        self.set_hold(id, 0, now);
    }

    pub(super) fn set_team(&mut self, who: &Who, team: u8, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if p.zone.id != world::ARENA.id || p.team == team {
            return;
        }
        p.team = team;
        self.broadcast(
            ServerMessage::Team {
                id: who.id.clone(),
                team,
            },
            now,
            |_| true,
        );
    }

    pub(super) fn set_match(&mut self, who: &Who, on: bool, now: Instant) {
        if self.live(who).is_none_or(|p| p.zone.id != world::ARENA.id) {
            return;
        }
        let message = if on {
            self.game
                .start(self.arena_layout, self.session_ms(now) as u64)
        } else {
            self.game.stop(None)
        };
        if let Some(message) = message {
            self.announce_match(message, now);
        }
    }

    fn set_hold(&mut self, id: &str, item: u8, now: Instant) {
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        if p.hold == item || (item != 0 && (p.zone.id != world::ARENA.id || p.link.is_none())) {
            return;
        }
        p.hold = item;
        self.broadcast(
            ServerMessage::Hold {
                id: id.into(),
                item,
            },
            now,
            |_| true,
        );
    }

    fn announce_match(&mut self, message: ServerMessage, now: Instant) {
        let on = self.game.on();
        self.metrics.match_changed(on);
        self.broadcast(message, now, |_| true);
        if !on {
            let holders: Vec<_> = self
                .players
                .values()
                .filter(|p| p.hold != 0)
                .map(|p| p.id.clone())
                .collect();
            for id in holders {
                self.set_hold(&id, 0, now);
            }
        }
    }

    pub(super) fn tick_match(&mut self, now: Instant) {
        if !self.game.on() {
            return;
        }
        let ms = self.session_ms(now) as u64;
        let mut online = 0;
        let mut views = Vec::new();
        for p in self
            .players
            .values()
            .filter(|p| p.link.is_some() && p.zone.id == world::ARENA.id)
        {
            online += 1;
            if p.riding.is_none() {
                views.push(p.sport_view(now));
            }
        }
        views.sort_unstable_by_key(|p| p.n);
        let (messages, send) = self.game.tick(ms, &views, online);
        for message in messages {
            match message {
                ServerMessage::Match { .. } => self.announce_match(message, now),
                ServerMessage::Hold { id, item } => self.set_hold(&id, item, now),
                _ => self.broadcast(message, now, |_| true),
            }
        }
        if send {
            let frame = self.game.frame(ms);
            for link in self
                .players
                .values()
                .filter(|p| p.zone.id == world::ARENA.id)
                .filter_map(|p| p.link.as_ref())
            {
                if matches!(link.tx.try_send(frame.clone()), Err(TrySendError::Full(_))) {
                    self.metrics.ball_frame_dropped();
                }
            }
        }
    }
}

impl Drop for Room {
    fn drop(&mut self) {
        if self.game.on() {
            self.metrics.match_changed(false);
        }
    }
}
