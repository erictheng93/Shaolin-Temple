//! 足球場地與共用球參數，對照 world/courts.ts。
use crate::ball::BallParams;
use serde::Deserialize;
use std::sync::LazyLock;
pub const GOAL_X: f64 = 12.5;
pub const GOAL_HALF_WIDTH: f64 = 1.5;
pub const GOAL_HEIGHT: f64 = 2.0;

pub(crate) fn football_params() -> &'static BallParams {
    #[derive(Deserialize)]
    struct Balls {
        football: BallParams,
    }
    static PARAMS: LazyLock<Balls> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../shared/balls.json")).expect("shared/balls.json")
    });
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
pub(crate) struct Court {
    pub(crate) bounds: Bounds,
    pub(crate) ceiling: f64,
    pub(crate) posts: Vec<Post>,
    pub(crate) bars: Vec<Bar>,
    pub(crate) nets: Vec<Net>,
    pub(crate) planes: Vec<f64>,
}

pub(crate) fn football_court() -> &'static Court {
    static COURT: LazyLock<Court> = LazyLock::new(|| {
        let mut court = Court {
            bounds: Bounds {
                min_x: -18.0,
                max_x: 18.0,
                min_z: -12.0,
                max_z: 12.0,
            },
            ceiling: 8.0,
            posts: vec![],
            bars: vec![],
            nets: vec![],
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
