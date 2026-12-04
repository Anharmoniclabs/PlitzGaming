use super::*;

fn pilot(game: &mut Game) {
    let curve = track_curve(game.distance);
    let compensating = curve * game.speed * game.speed * 0.27 / (3.4 * 19.0);
    let steer = compensating + (-5.1 - game.lateral) * 0.10 - game.lateral_speed * 0.025;
    game.step(1.0, steer, 0.0, game.charge > 0.38);
}

#[test]
fn stable_seed_and_clean_rematch() {
    let mut first = Game::new(7);
    let mut second = Game::new(7);
    let initial = second.clone();
    for _ in 0..900 {
        pilot(&mut first);
        pilot(&mut second);
    }
    assert_eq!(first, second);
    assert_ne!(first, Game::new(8));
    first.restart();
    assert_eq!(first, initial);
}

#[test]
fn completes_three_laps_with_exactly_one_finish() {
    let mut game = Game::new(17);
    let mut laps = 0;
    let mut finishes = 0;
    for _ in 0..16000 {
        pilot(&mut game);
        let state = game.snapshot();
        laps += (state.events & LAP != 0) as u32;
        finishes += (state.events & FINISH != 0) as u32;
        assert!(state.speed.is_finite() && state.lateral.abs() <= BODY_LIMIT);
        if state.finished {
            break;
        }
    }
    let finished = game.clone();
    game.step(1.0, 1.0, 0.0, true);
    assert_eq!(finished, game);
    assert_eq!((laps, finishes), (3, 1));
    let s = game.snapshot();
    assert_eq!((s.phase, s.s, s.lap, s.place), (2, 0.0, LAPS, 1));
    assert!(s.best_lap > 20.0 && s.best_lap <= s.last_lap);
}

#[test]
fn pause_freezes_entire_simulation_and_clock() {
    let mut game = Game::new(42);
    for _ in 0..160 {
        game.step(1.0, 0.0, 0.0, true);
    }
    game.set_paused(true);
    let held = game.clone();
    for _ in 0..60 {
        game.step(1.0, 0.5, 1.0, true);
    }
    assert_eq!(held, game);
    game.set_paused(false);
    game.step(1.0, 0.0, 0.0, false);
    assert_eq!(game.ticks, held.ticks + 1);
    assert!(game.distance > held.distance);
}

#[test]
fn held_boost_drains_and_cannot_oscillate_at_zero() {
    let mut game = Game::new(12);
    game.course.pads.clear();
    let mut starts = 0;
    for _ in 0..500 {
        game.step(1.0, 0.2, 0.0, true);
        starts += (game.events & BOOST != 0) as u32;
    }
    assert_eq!(starts, 1);
    assert!(!game.boosting && game.charge < 0.31);
    for _ in 0..100 {
        game.step(1.0, 0.2, 0.0, false);
    }
    game.step(1.0, 0.0, 0.0, true);
    assert_ne!(game.events & BOOST, 0);
}

#[test]
fn barrier_collision_bounds_body_and_produces_impact_event() {
    let mut game = Game::new(3);
    game.distance = 900.0;
    game.lateral = BODY_LIMIT - 0.03;
    game.lateral_speed = 9.0;
    game.speed = 65.0;
    game.step(0.0, 1.0, 0.0, false);
    assert_eq!(game.lateral, BODY_LIMIT);
    assert!(game.lateral_speed < 0.0 && game.speed < 65.0 && game.heave_speed > 0.0);
    assert_ne!(game.events & IMPACT, 0);
    for _ in 0..300 {
        game.step(1.0, 1.0, 0.0, false);
        assert!(game.lateral <= BODY_LIMIT);
    }
}

#[test]
fn rival_contact_on_the_other_side_of_the_lap_seam() {
    let mut game = Game::new(1);
    game.distance = TRACK_LENGTH - 0.7;
    game.lateral = -1.0;
    game.speed = 60.0;
    game.rivals[0].distance = 0.6;
    game.rivals[0].lateral = -1.0;
    game.rivals[0].speed = 30.0;
    game.step(1.0, 0.0, 0.0, false);
    assert_ne!(game.events & IMPACT, 0);
    assert!(game.speed < 55.0);
    assert!((game.lateral - game.rivals[0].lateral).abs() >= 1.64);
}

#[test]
fn visibility_combines_spatial_and_active_masks_on_periodic_track() {
    let mut game = Game::new(5);
    game.distance = TRACK_LENGTH - 20.0;
    game.rivals[0].distance = TRACK_LENGTH + 5.0;
    game.rivals[1].distance = TRACK_LENGTH - 300.0;
    game.rivals[2].distance = FINISH_DISTANCE;
    game.rivals[3].distance = TRACK_LENGTH + 400.0;
    assert_eq!(game.visible_opponents(100.0), 1);
    assert_eq!(game.visible_opponents(500.0), 0b1001);
}

#[test]
fn save_restore_and_replay_match_for_ten_thousand_ticks() {
    let mut a = Game::new(91);
    for _ in 0..531 {
        pilot(&mut a);
    }
    let bytes = a.save_bytes();
    let mut b = Game::new(22);
    b.restore_bytes(&bytes).unwrap();
    assert_eq!(a, b);
    for tick in 0..10_000 {
        let steering = [0.2, -0.34, 0.1, -0.05][(tick / 120) % 4];
        a.step(0.58, steering, 0.0, tick % 2300 < 54);
        b.step(0.58, steering, 0.0, tick % 2300 < 54);
        assert_eq!(a.save_bytes(), b.save_bytes());
    }
}

#[test]
fn rejects_corrupt_or_foreign_save_without_mutating_world() {
    let mut game = Game::new(3);
    for _ in 0..130 {
        pilot(&mut game);
    }
    let original = game.clone();
    let mut bytes = game.save_bytes();
    assert_eq!(game.restore_bytes(&bytes[..10]), Err(SaveError::Length));
    bytes[51] ^= 0xff;
    assert_eq!(game.restore_bytes(&bytes), Err(SaveError::Checksum));
    assert_eq!(game, original);
    let valid = game.save_bytes();
    game.course.pads.clear();
    assert_eq!(game.restore_bytes(&valid), Err(SaveError::WrongCourse));
}

#[test]
fn recharge_is_driven_by_course_source_and_retained_on_restart() {
    let mut game = Game::new(111);
    game.course.pads = std::vec![engine_runtime::Pad {
        id: 1,
        s: 200.0,
        lateral: 1.8,
        half_width: 0.8,
        charge: 0.3
    }];
    let edited_course = game.course.clone();
    game.distance = 199.2;
    game.speed = 70.0;
    game.lateral = 1.8;
    game.charge = 0.1;
    game.step(1.0, 0.0, 0.0, false);
    assert_ne!(game.events & RECHARGE, 0);
    assert!(game.charge > 0.39);
    game.step(1.0, 0.0, 0.0, false);
    assert_eq!(game.events & RECHARGE, 0);
    game.restart();
    assert_eq!(game.course, edited_course);
}

#[test]
fn numerical_integration_closes_the_circuit_and_station_seams_are_smooth() {
    let mut heading = 0.0f64;
    let (mut x, mut z) = (0.0f64, 0.0f64);
    let step = 0.25;
    for i in 0..14400 {
        let s = (i as f32 + 0.5) * step;
        let turn = track_curve(s) as f64 * step as f64;
        x += (heading + turn * 0.5).sin() * step as f64;
        z += (heading + turn * 0.5).cos() * step as f64;
        heading += turn;
    }
    assert!((heading - core::f64::consts::TAU).abs() < 1e-5);
    assert!(x.abs() < 0.01 && z.abs() < 0.01);
    assert!((track_height(-0.01) - track_height(0.01)).abs() < 1e-4);
}

#[test]
fn invalid_analog_input_is_neutral() {
    let mut faulty = Game::new(7);
    let mut neutral = faulty.clone();
    for _ in 0..60 {
        faulty.step(f32::NAN, f32::INFINITY, f32::NEG_INFINITY, false);
        neutral.step(0.0, 0.0, 0.0, false);
    }
    assert_eq!(faulty, neutral);
}

#[test]
fn profile_tuning_is_validated_and_changes_motion() {
    let mut fast = Game::new(4);
    let mut slow = fast.clone();
    assert!(fast.set_profile(Handling::preset(2).unwrap()));
    assert!(slow.set_profile(Handling::preset(1).unwrap()));
    for _ in 0..60 {
        fast.step(1.0, 0.0, 0.0, false);
        slow.step(1.0, 0.0, 0.0, false);
    }
    assert!(fast.speed > slow.speed);
    let mut bad = fast.profile();
    bad.thrust = f32::NAN;
    assert!(!fast.set_profile(bad));
    assert_eq!(fast.profile().id, 2);
    let mut imposter = fast.profile();
    imposter.thrust += 1.0;
    assert!(!fast.set_profile(imposter));
}

#[test]
fn session_restores_mid_mission_checked_course_and_old_race_save() {
    let mut g = Game::new(999);
    g.set_profile(Handling::preset(2).unwrap());
    let next = g.course.pads[0];
    assert!(g.start_mission(&[next.id, g.course.pads[1].id], 500));
    g.distance = next.s - 0.3;
    g.lateral = next.lateral;
    g.speed = 70.0;
    g.step(1.0, 0.0, 0.0, false);
    assert_eq!(g.mission().progress, 1);
    g.set_paused(true);
    let saved = g.save_session();
    g.step(1.0, -1.0, 1.0, true);
    let mut fresh = Game::new(77);
    fresh.restore_session(&saved).unwrap();
    assert_eq!(fresh, g);
    let legacy = g.save_bytes();
    fresh.restore_session(&legacy).unwrap();
    assert_eq!(fresh.mission().status, MissionStatus::Idle);
    assert_eq!(fresh.profile().id, 0);
    let before = fresh.clone();
    let mut bad = saved.clone();
    let count = 4 + SAVE_BYTES + 11 * 4;
    bad[count..count + 4].copy_from_slice(&u32::MAX.to_le_bytes());
    let end = bad.len() - 4;
    let sum = super::save::checksum(&bad[..end]);
    bad[end..].copy_from_slice(&sum.to_le_bytes());
    assert!(fresh.restore_session(&bad).is_err());
    assert_eq!(fresh, before);
}

#[test]
fn crossing_multiple_mission_triggers_in_one_tick_uses_physical_order() {
    let mut g = Game::new(3);
    g.course.pads = std::vec![
        engine_runtime::Pad {
            id: 17,
            s: 201.0,
            lateral: 0.0,
            half_width: 2.0,
            charge: 0.2
        },
        engine_runtime::Pad {
            id: 88,
            s: 200.5,
            lateral: 0.0,
            half_width: 2.0,
            charge: 0.2
        }
    ];
    assert!(g.start_mission(&[17, 88], 20));
    g.distance = 200.0;
    g.speed = 78.0;
    g.step(1.0, 0.0, 0.0, false);
    assert_eq!(g.mission().progress, 1);
    let valid = g.clone();
    assert!(!g.start_mission(&[9999], 20));
    assert_eq!(g, valid);
}
