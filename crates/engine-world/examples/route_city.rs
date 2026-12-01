use engine_world::{
    navigation::{NavGrid, RouteStatus},
    Coord, World, CELLS, GENERATOR_VERSION,
};
use std::time::Duration;

fn main() {
    let mut world = World::new(8173, 2, 2).expect("world workers");
    let coord = Coord(0, 0);
    world.request(coord, GENERATOR_VERSION, 1).expect("submit");
    world
        .wait_to(1, Duration::from_secs(2))
        .expect("chunk available");
    let chunk = world
        .asset(world.entity(coord).expect("published"))
        .expect("chunk handle");
    let mut grid = NavGrid::from_chunk(&chunk);
    let start = 2 * CELLS;
    let goal = start + CELLS - 1;
    let route = grid.route(start, goal, CELLS * CELLS);
    assert_eq!(route.status, RouteStatus::Found);
    assert!(route.cells.iter().all(|&i| grid.blocked(i) == Some(false)));
    for z in 0..CELLS {
        grid.set_blocked(z * CELLS + 8, true);
    }
    let closed = grid.route(start, goal, CELLS * CELLS);
    assert_eq!(closed.status, RouteStatus::Unreachable);
    println!(
        "{} building lots; shortest route {} steps, {} cells expanded; full barrier gives {:?}.",
        chunk.buildings.len(),
        route.cells.len() - 1,
        route.expanded,
        closed.status
    );
}
