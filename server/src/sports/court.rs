//! 演武場場地與共用球參數，對照 world/courts.ts。
use crate::ball::BallParams;
use serde::Deserialize;
use std::sync::LazyLock;
pub const GOAL_X: f64 = 12.5;
pub const GOAL_HALF_WIDTH: f64 = 1.5;
pub const GOAL_HEIGHT: f64 = 2.0;

#[derive(Deserialize)]
struct Balls {
    football: BallParams,
    shuttle: BallParams,
    volleyball: BallParams,
    basketball: BallParams,
    dodgeball: BallParams,
}
static PARAMS: LazyLock<Balls> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../shared/balls.json")).expect("shared/balls.json")
});
pub(crate) fn shuttle_params() -> &'static BallParams {
    &PARAMS.shuttle
}
pub(crate) fn volleyball_params() -> &'static BallParams {
    &PARAMS.volleyball
}
pub(crate) fn basketball_params() -> &'static BallParams {
    &PARAMS.basketball
}
pub(crate) fn football_params() -> &'static BallParams {
    &PARAMS.football
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Bounds {
    pub(crate) min_x: f64,
    pub(crate) max_x: f64,
    pub(crate) min_z: f64,
    pub(crate) max_z: f64,
}
#[derive(Debug, PartialEq, Deserialize)]
pub(crate) struct Post {
    pub(crate) x: f64,
    pub(crate) z: f64,
    pub(crate) r: f64,
    pub(crate) h: f64,
}
#[derive(Debug, PartialEq, Deserialize)]
pub(crate) struct Bar {
    pub(crate) ax: f64,
    pub(crate) az: f64,
    pub(crate) bx: f64,
    pub(crate) bz: f64,
    pub(crate) y: f64,
    pub(crate) r: f64,
}
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Axis {
    X,
    Z,
}
#[derive(Debug, PartialEq, Deserialize)]
pub(crate) struct Net {
    pub(crate) axis: Axis,
    pub(crate) at: f64,
    pub(crate) from: f64,
    pub(crate) to: f64,
    pub(crate) y0: f64,
    pub(crate) y1: f64,
    pub(crate) restitution: f64,
}
#[derive(Debug, PartialEq, Deserialize)]
pub(crate) struct Ring {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    #[serde(rename = "R")]
    pub radius: f64,
    #[serde(rename = "r")]
    pub tube: f64,
    pub restitution: f64,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Backboard {
    pub min_x: f64,
    pub max_x: f64,
    pub min_y: f64,
    pub max_y: f64,
    pub min_z: f64,
    pub max_z: f64,
    pub restitution: f64,
}
#[derive(Debug, PartialEq, Deserialize)]
pub(crate) struct Court {
    pub(crate) bounds: Bounds,
    pub(crate) ceiling: f64,
    pub(crate) posts: Vec<Post>,
    pub(crate) bars: Vec<Bar>,
    pub(crate) nets: Vec<Net>,
    pub(crate) planes: Vec<f64>,
    #[serde(default)]
    pub(crate) rings: Vec<Ring>,
    #[serde(default)]
    pub(crate) boxes: Vec<Backboard>,
}

pub(crate) fn football_court() -> &'static Court {
    static COURT: LazyLock<Court> = LazyLock::new(|| {
        let mut court = Court {
            bounds: ARENA_BOUNDS,
            ceiling: 8.0,
            posts: vec![],
            bars: vec![],
            nets: vec![],
            rings: vec![],
            boxes: vec![],
            planes: vec![GOAL_X, -GOAL_X],
        };
        let net = |axis, at, from, to| Net {
            axis,
            at,
            from,
            to,
            y0: 0.0,
            y1: GOAL_HEIGHT,
            restitution: 0.1,
        };
        for side in [1.0, -1.0] {
            let x = side * GOAL_X;
            let back = x + side;
            court.bars.push(Bar {
                ax: x,
                az: -GOAL_HALF_WIDTH,
                bx: x,
                bz: GOAL_HALF_WIDTH,
                y: GOAL_HEIGHT,
                r: 0.05,
            });
            court
                .nets
                .push(net(Axis::X, back, -GOAL_HALF_WIDTH, GOAL_HALF_WIDTH));
            for z in [-GOAL_HALF_WIDTH, GOAL_HALF_WIDTH] {
                court.posts.push(Post {
                    x,
                    z,
                    r: 0.05,
                    h: GOAL_HEIGHT,
                });
                court.nets.push(net(Axis::Z, z, x.min(back), x.max(back)));
            }
        }
        court
    });
    &COURT
}

const ARENA_BOUNDS: Bounds = Bounds {
    min_x: -18.0,
    max_x: 18.0,
    min_z: -12.0,
    max_z: 12.0,
};

pub(super) const HALF_LENGTH: f64 = 6.7;
pub(super) const HALF_WIDTH: f64 = 3.05;
pub(super) const SERVE_X: f64 = 3.5;
pub(super) const SERVE_Y: f64 = 1.0;
pub(super) const RACK_X: f64 = 3.5;
pub(super) const RACK_Z: f64 = 4.6;
pub(super) const RACKETS: usize = 8;
pub(crate) fn badminton_court() -> &'static Court {
    static COURT: LazyLock<Court> = LazyLock::new(|| Court {
        bounds: ARENA_BOUNDS,
        ceiling: 12.,
        posts: [-HALF_WIDTH, HALF_WIDTH]
            .map(|z| Post {
                x: 0.,
                z,
                r: 0.04,
                h: 1.55,
            })
            .into(),
        bars: vec![],
        nets: vec![Net {
            axis: Axis::X,
            at: 0.,
            from: -HALF_WIDTH,
            to: HALF_WIDTH,
            y0: 0.77,
            y1: 1.54,
            restitution: 0.1,
        }],
        rings: vec![],
        boxes: vec![],
        planes: vec![],
    });
    &COURT
}

pub(super) const VOLLEY_HALF_LENGTH: f64 = 9.;
pub(super) const VOLLEY_HALF_WIDTH: f64 = 4.5;
pub(super) const VOLLEY_SERVE_X: f64 = 8.5;
pub(super) const VOLLEY_SERVE_Y: f64 = 2.2;

pub(crate) fn volleyball_court() -> &'static Court {
    static COURT: LazyLock<Court> = LazyLock::new(|| Court {
        bounds: ARENA_BOUNDS,
        ceiling: 12.,
        posts: [-5., 5.]
            .map(|z| Post {
                x: 0.,
                z,
                r: 0.05,
                h: 2.55,
            })
            .into(),
        bars: vec![],
        nets: vec![Net {
            axis: Axis::X,
            at: 0.,
            from: -5.,
            to: 5.,
            y0: 1.4,
            y1: 2.43,
            restitution: 0.3,
        }],
        rings: vec![],
        boxes: vec![],
        planes: vec![],
    });
    &COURT
}

pub(super) const HOOP_X: f64 = 12.425;
pub(super) const HOOP_Y: f64 = 3.05;
pub(crate) fn basketball_court() -> &'static Court {
    static COURT: LazyLock<Court> = LazyLock::new(|| Court {
        bounds: ARENA_BOUNDS,
        ceiling: 12.,
        posts: [15., -15.]
            .map(|x| Post {
                x,
                z: 0.,
                r: 0.09,
                h: 3.2,
            })
            .into(),
        bars: vec![],
        nets: vec![],
        planes: vec![],
        rings: [HOOP_X, -HOOP_X]
            .map(|x| Ring {
                x,
                y: HOOP_Y,
                z: 0.,
                radius: 0.225,
                tube: 0.02,
                restitution: 0.55,
            })
            .into(),
        boxes: [12.8, -12.8]
            .map(|x| Backboard {
                min_x: x - 0.025,
                max_x: x + 0.025,
                min_y: 2.975,
                max_y: 4.025,
                min_z: -0.9,
                max_z: 0.9,
                restitution: 0.55,
            })
            .into(),
    });
    &COURT
}

pub(super) const INNER_HALF_LENGTH: f64 = 6.;
pub(super) const INNER_HALF_WIDTH: f64 = 4.;
pub(super) const DODGEBALL_X: f64 = 7.5;
pub(crate) fn dodgeball_params() -> &'static BallParams {
    &PARAMS.dodgeball
}
pub(crate) fn dodgeball_court() -> &'static Court {
    static COURT: Court = Court {
        bounds: ARENA_BOUNDS,
        ceiling: 8.,
        posts: vec![],
        bars: vec![],
        nets: vec![],
        planes: vec![],
        rings: vec![],
        boxes: vec![],
    };
    &COURT
}
