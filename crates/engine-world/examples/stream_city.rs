use engine_world::{Coord, Event, World, CELLS, GENERATOR_VERSION};
use std::time::Duration;

fn load(workers: usize) -> Vec<u64> {
    let mut world = World::new(42, workers, 8).expect("worker pool");
    let coords = [Coord(-1, 0), Coord(0, 0), Coord(1, 0)];
    for &c in coords.iter().rev() {
        world.request(c, GENERATOR_VERSION, 10).unwrap()
    }
    world.wait_to(10, Duration::from_secs(2)).unwrap();
    let mut stamps = Vec::new();
    while let Some(Event::Loaded { coord, stamp, .. }) = world.pop_event() {
        println!(
            "{workers} workers, tick {}, chunk {:?}, stamp {stamp:016x}",
            world.tick(),
            coord
        );
        stamps.push(stamp);
    }
    let read = |coord| world.asset(world.entity(coord).unwrap()).unwrap();
    let [west, mid, east] = coords.map(read);
    for z in 0..=CELLS {
        assert_eq!(west.height_cm(CELLS, z), mid.height_cm(0, z));
        assert_eq!(mid.height_cm(CELLS, z), east.height_cm(0, z));
    }
    let original = mid.digest();
    world.request(coords[1], 99, 11).unwrap();
    world.wait_to(11, Duration::from_secs(2)).unwrap();
    assert_eq!(
        original,
        world
            .asset(world.entity(coords[1]).unwrap())
            .unwrap()
            .digest()
    );
    let id = world.entity(coords[2]).unwrap();
    world.request(coords[2], GENERATOR_VERSION, 12).unwrap();
    world.unload(coords[2]);
    world.request(Coord(2, 0), GENERATOR_VERSION, 12).unwrap();
    world.wait_to(12, Duration::from_secs(2)).unwrap();
    assert!(world.asset(id).is_none() && world.entity(coords[2]).is_none());
    println!(
        "Verified shared borders, failed reload and unload; retained {} original building lots.",
        east.buildings.len()
    );
    stamps
}
fn main() {
    assert_eq!(load(1), load(4));
}
