use super::*;
use crate::protocol::{Title, TitleTier};
use crate::titles::{TRACKS, tier_of, track_index};

impl Player {
    pub(super) fn take_finished_chant(&mut self, now: Instant) -> bool {
        // web/src/game/gameplay/modules/chant.ts CHANT_MS
        self.chant_at
            .take_if(|at| now.saturating_duration_since(*at) >= Duration::from_secs(24))
            .is_some()
    }
    fn tier(&self, i: usize) -> Option<TitleTier> {
        tier_of(i, self.counts[i]).try_into().ok()
    }
    pub(super) fn display_title(&self) -> Option<Title> {
        let i = self.title?;
        Some(Title {
            track: TRACKS[i].id.clone(),
            tier: self.tier(i)?,
        })
    }
    pub(super) fn title_message(&self) -> ServerMessage {
        let title = self.display_title();
        ServerMessage::Title {
            id: self.id.clone(),
            tier: title.as_ref().map(|t| t.tier),
            track: title.map(|t| t.track),
        }
    }
    pub(super) fn unlocked_message(&self) -> ServerMessage {
        ServerMessage::Titles {
            unlocked: TRACKS
                .iter()
                .enumerate()
                .filter_map(|(i, track)| Some((track.id.clone(), self.tier(i)?)))
                .collect(),
        }
    }
}
impl Membership {
    pub async fn title(&self, track: Option<usize>) {
        let _ = self
            .room
            .send(RoomCommand::Title {
                who: self.who.clone(),
                track,
            })
            .await;
    }
}
impl Room {
    pub(super) fn settle_chant(&mut self, id: &str, now: Instant) {
        if self
            .players
            .get_mut(id)
            .is_some_and(|p| p.take_finished_chant(now))
        {
            self.count_title(id, "chant", now);
        }
    }
    pub(super) fn set_title(&mut self, who: &Who, track: Option<usize>, now: Instant) {
        let Some(p) = self.live(who) else { return };
        if track.is_some_and(|i| p.tier(i).is_none()) {
            return;
        }
        p.title_manual = true;
        if p.title == track {
            return;
        }
        p.title = track;
        let message = p.title_message();
        self.broadcast(message, now, |_| true);
    }
    pub(super) fn count_title(&mut self, id: &str, track: &str, now: Instant) {
        self.increment_title(id, track_index(track).expect("known title track"), now);
    }
    /// 同 `count_title`，但距離上次計入不到 `gap` 就不算（動作本身照常接受與廣播）。
    pub(super) fn count_title_spaced(
        &mut self,
        id: &str,
        track: &str,
        gap: Duration,
        now: Instant,
    ) {
        let i = track_index(track).expect("known title track");
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        if p.counted_at[i].is_some_and(|at| now.saturating_duration_since(at) < gap) {
            return;
        }
        p.counted_at[i] = Some(now);
        self.increment_title(id, i, now);
    }
    fn increment_title(&mut self, id: &str, i: usize, now: Instant) {
        let Some(p) = self.players.get_mut(id) else {
            return;
        };
        let before = p.tier(i);
        p.counts[i] = p.counts[i].saturating_add(1);
        if before == p.tier(i) {
            return;
        }
        if !p.title_manual {
            p.title = Some(i);
        }
        let display = (p.title == Some(i)).then(|| p.title_message());
        let unlocked = p.unlocked_message();
        self.send_to(id, unlocked, now);
        if let Some(msg) = display {
            self.broadcast(msg, now, |_| true);
        }
    }
    pub(super) fn count_goal(&mut self, msg: &ServerMessage, now: Instant) {
        if let ServerMessage::Score {
            by: Some(id),
            reason,
            ..
        } = msg
            && reason == "goal"
            && let Some(p) = self.players.get_mut(id)
        {
            let i = *p.foot.get_or_insert_with(|| {
                track_index(if rand::random() {
                    "goal_left"
                } else {
                    "goal_right"
                })
                .unwrap()
            });
            self.increment_title(id, i, now);
        }
    }
}
