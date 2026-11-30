use super::*;
use serde::Deserialize;
use serde_json::{Value, json};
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
    #[serde(default)]
    remove: Vec<u8>,
    action: Option<Action>,
}

#[derive(Deserialize)]
struct Action {
    n: u8,
    action: String,
    dir: f64,
    #[serde(default)]
    rand: Vec<f64>,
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
    replay(include_str!("../../tests/football-script.json"), 1);
}
#[test]
fn badminton_matches_shared_scripts() {
    replay(include_str!("../../tests/badminton-script.json"), 2);
}
#[test]
fn volleyball_matches_shared_scripts() {
    replay(include_str!("../../tests/volleyball-script.json"), 4);
}
#[test]
fn basketball_matches_shared_scripts() {
    replay(include_str!("../../tests/basketball-script.json"), 3);
}

fn replay(data: &str, layout: u8) {
    #[derive(Deserialize)]
    struct Fixture<'a> {
        #[serde(borrow)]
        cases: Vec<Case<'a>>,
    }
    let file: Fixture = serde_json::from_str(data).unwrap();
    assert!(file.cases.len() >= 10);
    for Case {
        name,
        steps,
        mut players,
        script,
        expected,
    } in file.cases
    {
        let draws = std::cell::RefCell::new(Vec::new().into_iter());
        let (mut sport, _) =
            Sport::for_layout(layout, || draws.borrow_mut().next().unwrap_or(0.5)).unwrap();
        let mut acks = Vec::new();
        let mut outcomes = Vec::new();
        let mut samples = expected["samples"].as_array().unwrap().iter();
        let mut script = script.into_iter().peekable();
        for step in 0..steps {
            while let Some(command) = script.next_if(|command| command.at == step) {
                for p in command.set {
                    if let Some(slot) = players.iter_mut().find(|who| who.n == p.n) {
                        *slot = p;
                    } else {
                        players.push(p);
                    }
                }
                players.retain(|p| !command.remove.contains(&p.n));
                if let Some(a) = command.action {
                    let player = players.iter().find(|who| who.n == a.n).unwrap();
                    *draws.borrow_mut() = a.rand.into_iter();
                    acks.push(sport.action(player, &a.action, a.dir).err());
                }
            }
            for p in &mut players {
                p.x += p.vx / 60.;
                p.z += p.vz / 60.;
            }
            for outcome in sport.step(&players) {
                let value = match outcome {
                    Outcome::Score(goal) => {
                        let mut value = json!({"step": step, "side": goal.side, "by": goal.by, "reason": goal.reason});
                        if let Some(points) = goal.points {
                            value["points"] = json!(points);
                        }
                        if !matches!(sport, Sport::Football(_)) {
                            value["t"] = json!("score");
                        }
                        value
                    }
                    Outcome::Hold { id, item } => {
                        json!({"step": step, "t": "hold", "id": id, "item": item})
                    }
                };
                outcomes.push(value);
            }
            if step % 30 == 29 {
                let sample = samples.next().unwrap();
                assert_eq!(sample["step"], step, "{name}");
                let ball = sport.snapshot();
                if matches!(sport, Sport::Basketball(_)) {
                    assert_eq!(sample["holder"], ball.holder, "{name}");
                } else {
                    assert_eq!(sample["frozen"], ball.frozen, "{name}");
                }
                near(ball.x, &sample["x"], &name);
                near(ball.y, &sample["y"], &name);
                near(ball.z, &sample["z"], &name);
            }
        }
        assert!(
            samples.next().is_none() && script.next().is_none(),
            "{name}"
        );
        assert_eq!(json!(acks), expected["acks"], "{name}");
        assert_eq!(json!(outcomes), expected["outcomes"], "{name}");
        let want = &expected["ball"];
        let b = sport.snapshot();
        if matches!(sport, Sport::Basketball(_)) {
            assert_eq!(want["holder"], b.holder, "{name}");
        }
        assert_eq!(want["frozen"], b.frozen, "{name}");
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
