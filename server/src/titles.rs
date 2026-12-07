use serde::Deserialize;
use std::sync::LazyLock;

pub const TRACK_COUNT: usize = 10;

#[derive(Deserialize)]
pub struct Track {
    pub id: String,
    pub tiers: [u32; 3],
}

pub static TRACKS: LazyLock<[Track; TRACK_COUNT]> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Catalog {
        tracks: [Track; TRACK_COUNT],
    }
    serde_json::from_str::<Catalog>(include_str!("../../shared/titles.json"))
        .expect("valid title catalog")
        .tracks
});

pub fn track_index(id: &str) -> Option<usize> {
    TRACKS.iter().position(|track| track.id == id)
}

pub fn tier_of(index: usize, count: u32) -> u8 {
    TRACKS[index].tiers.partition_point(|limit| count >= *limit) as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_threshold_boundaries() {
        assert_eq!(track_index("unknown"), None);
        for (i, track) in TRACKS.iter().enumerate() {
            assert_eq!(track_index(&track.id), Some(i));
            assert_eq!(tier_of(i, 0), 0);
            for (j, limit) in track.tiers.iter().enumerate() {
                assert_eq!(tier_of(i, limit - 1), j as u8);
                assert_eq!(tier_of(i, *limit), j as u8 + 1);
            }
        }
    }
}
