use engine_world::{
    entities::Entities, Coord, Event, GenerateError, Progress, StreamError, World, CELLS,
};
use std::sync::Arc;
use std::time::Duration;
const WAIT: Duration = Duration::from_secs(3);
#[test]
fn stale_entities_are_rejected_after_slot_reuse() {
    let mut es = Entities::with_capacity(1);
    let old = es.insert(4).unwrap();
    assert!(es.insert(7).is_err());
    assert_eq!(es.remove(old), Some(4));
    let current = es.insert(11).unwrap();
    assert_ne!(current, old);
    assert_eq!(es.get(old), None);
    assert_eq!(es.replace(old, 5), Err(5));
    assert_eq!(es.replace(current, 12), Ok(11));
    assert_eq!(es.get(current), Some(&12));
}
fn batch(workers: usize, coords: &[Coord]) -> Vec<(Coord, u64)> {
    let mut w = World::new(996, workers, 12).unwrap();
    for &c in coords {
        w.request(c, 1, 7).unwrap();
    }
    assert_eq!(w.advance_to(6), Ok(Progress::Committed));
    assert!(w.entity(coords[0]).is_none());
    w.wait_to(7, WAIT).unwrap();
    let mut ordered = Vec::new();
    while let Some(Event::Loaded { coord, stamp, .. }) = w.pop_event() {
        ordered.push((coord, stamp));
    }
    let chunks =
        [Coord(-1, 0), Coord(0, 0), Coord(0, 1)].map(|c| w.asset(w.entity(c).unwrap()).unwrap());
    for a in 0..=CELLS {
        assert_eq!(chunks[0].height_cm(CELLS, a), chunks[1].height_cm(0, a));
        assert_eq!(chunks[1].height_cm(a, CELLS), chunks[2].height_cm(a, 0));
    }
    assert_eq!(chunks[0].buildings.len(), 16);
    ordered
}
#[test]
fn worker_count_and_request_order_preserve_shared_borders_and_commit_order() {
    let a = Coord(-1, 0);
    let b = Coord(0, 0);
    let c = Coord(0, 1);
    let first = batch(1, &[a, b, c]);
    assert_eq!(first.iter().map(|&(k, _)| k).collect::<Vec<_>>(), [a, b, c]);
    assert_eq!(first, batch(4, &[c, b, a]));
}
#[test]
fn wrong_generator_keeps_live_asset_and_external_handles_are_owned() {
    let mut w = World::new(5, 2, 3).unwrap();
    let c = Coord(0, 0);
    w.request(c, 1, 2).unwrap();
    w.wait_to(2, WAIT).unwrap();
    let entity = w.entity(c).unwrap();
    let initial = w.asset(entity).unwrap();
    w.pop_event();
    w.request(c, 77, 4).unwrap();
    w.wait_to(4, WAIT).unwrap();
    assert_eq!(
        w.pop_event(),
        Some(Event::Failed {
            coord: c,
            error: GenerateError::UnsupportedVersion(77)
        })
    );
    assert!(Arc::ptr_eq(&initial, &w.asset(entity).unwrap()));
    assert!(w.unload(c));
    assert!(w.asset(entity).is_none());
    assert_eq!(Arc::strong_count(&initial), 1);
    assert_eq!(initial.buildings.len(), 16);
}
#[test]
fn cancellation_and_failed_admission_preserve_expected_residency() {
    let mut w = World::new(8, 1, 2).unwrap();
    let a = Coord(0, 0);
    let b = Coord(1, 0);
    let c = Coord(2, 0);
    w.request(a, 1, 5).unwrap();
    w.unload(a);
    w.request(b, 1, 6).unwrap();
    w.wait_to(6, WAIT).unwrap();
    assert!(w.entity(a).is_none());
    assert_eq!(w.stale_results(), 1);
    assert_eq!(w.request(a, 1, 5), Err(StreamError::PastTick));
    w.request(a, 1, 8).unwrap();
    assert_eq!(w.request(c, 1, 8), Err(StreamError::Capacity));
    w.wait_to(8, WAIT).unwrap();
    assert!(w.entity(a).is_some() && w.entity(b).is_some() && w.entity(c).is_none());
    assert_eq!(w.dropped_events(), 1);
}
#[test]
fn superseded_generation_cannot_replace_new_request() {
    let mut w = World::new(7, 1, 8).unwrap();
    let a = Coord(2, 1);
    w.request(a, 41, 3).unwrap();
    w.request(a, 1, 4).unwrap();
    w.wait_to(3, WAIT).unwrap();
    assert!(w.entity(a).is_none());
    w.wait_to(4, WAIT).unwrap();
    assert!(matches!(w.pop_event(),Some(Event::Loaded{coord,..}) if coord==a));
    assert!(w.pop_event().is_none());
}
