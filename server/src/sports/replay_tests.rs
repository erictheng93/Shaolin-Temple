use super::*;
use serde::Deserialize;
use serde_json::{Value, json};
#[derive(Deserialize)]
struct Case<'a> {
    name: String,
    steps: usize,
    #[serde(rename = "sampleEvery")]
    sample_every: Option<usize>,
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

#[test]
fn dodgeball_matches_shared_scripts() {
    replay(include_str!("../../tests/dodgeball-script.json"), 5);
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
        sample_every,
        mut players,
        mut script,
        expected,
    } in file.cases
    {
        let sample_every = sample_every.unwrap_or(30);
        let draws = std::cell::RefCell::new(Vec::new().into_iter());
        let (mut sport, _) =
            Sport::for_layout(layout, || draws.borrow_mut().next().unwrap_or(0.5)).unwrap();
        let mut acks = Vec::new();
        let mut outcomes = Vec::new();
        let mut samples = expected["samples"].as_array().unwrap().iter();
        // 同一步的命令維持原順序；固定資料允許不同步數交錯排列。
        script.sort_by_key(|cmd| cmd.at);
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
                        if let Some(target) = goal.target {
                            value["target"] = json!(target);
                        }
                        if let Some(points) = goal.points {
                            value["points"] = json!(points);
                        }
                        if !matches!(sport, Sport::Football(_)) {
                            value["t"] = json!("score");
                        }
                        value
                    }
                    Outcome::End(winner) => json!({"t":"end","step":step,"winner":winner}),
                    Outcome::Round(r) => {
                        let mut value = json!(r.data);
                        value["t"] = json!("round");
                        value["step"] = json!(step);
                        value["countdownMs"] = json!(r.countdown_ms);
                        value
                    }
                    Outcome::Hold { id, item } => {
                        json!({"step": step, "t": "hold", "id": id, "item": item})
                    }
                };
                outcomes.push(value);
            }
            if (step + 1).is_multiple_of(sample_every) {
                let sample = samples.next().unwrap();
                assert_eq!(sample["step"], step, "{name}");
                check_balls(&sport, sample, false, &name);
            }
        }
        assert!(
            samples.next().is_none() && script.next().is_none(),
            "{name}"
        );
        assert_eq!(json!(acks), expected["acks"], "{name}");
        assert_eq!(json!(outcomes), expected["outcomes"], "{name}");
        check_balls(&sport, &expected, true, &name);
    }
}

fn check_balls<R: FnMut() -> f64>(
    sport: &Sport<R>,
    expected: &Value,
    final_state: bool,
    name: &str,
) {
    let multi = matches!(sport, Sport::Dodgeball(_));
    if multi {
        assert_eq!(
            expected["balls"].as_array().unwrap().len(),
            sport.ball_count(),
            "{name}"
        );
    }
    for id in 0..sport.ball_count() {
        let b = sport.snapshot(id);
        let want = if multi {
            &expected["balls"][id]
        } else if final_state {
            &expected["ball"]
        } else {
            expected
        };
        if multi || matches!(sport, Sport::Basketball(_)) {
            assert_eq!(want["holder"], b.holder, "{name}");
        }
        if final_state || !(multi || matches!(sport, Sport::Basketball(_))) {
            assert_eq!(want["frozen"], b.frozen, "{name}");
        }
        for (key, value) in [("x", b.x), ("y", b.y), ("z", b.z)] {
            near(value, &want[key], name);
        }
        if final_state {
            for (key, value) in [("vx", b.vx), ("vy", b.vy), ("vz", b.vz)] {
                near(value, &want[key], name);
            }
        }
    }
}
