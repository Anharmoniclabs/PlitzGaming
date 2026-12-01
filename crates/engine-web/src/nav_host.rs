//! Numeric bridge for a single generated 16×16 chunk. All route selection remains in engine-world.
use engine_world::{
    navigation::{NavGrid, RouteStatus},
    Coord, CELLS,
};
use std::cell::RefCell;

const AREA: usize = CELLS * CELLS;
struct Lab {
    generated: NavGrid,
    current: NavGrid,
    tiles: [u8; AREA],
    path: Vec<u16>,
    expanded: u32,
}
impl Lab {
    fn new(seed: u32) -> Self {
        let generated = NavGrid::generated_chunk(seed, Coord(0, 0));
        let mut tiles = [0; AREA];
        for (i, tile) in tiles.iter_mut().enumerate() {
            *tile = u8::from(generated.blocked(i) == Some(true));
        }
        Self {
            current: generated.clone(),
            generated,
            tiles,
            path: Vec::new(),
            expanded: 0,
        }
    }
}
thread_local! { static LAB: RefCell<Lab> = RefCell::new(Lab::new(8173)); }
#[no_mangle]
pub extern "C" fn pg_nav_reset(seed: u32) {
    LAB.with(|l| *l.borrow_mut() = Lab::new(seed));
}
/// Returns false for generated buildings and out-of-grid cells.
#[no_mangle]
pub extern "C" fn pg_nav_toggle(cell: u32) -> bool {
    LAB.with(|l| {
        let mut l = l.borrow_mut();
        let id = cell as usize;
        if l.generated.blocked(id) != Some(false) {
            return false;
        }
        let closed = l.current.blocked(id) == Some(false);
        l.current.set_blocked(id, closed);
        l.tiles[id] = if closed { 2 } else { 0 };
        true
    })
}
/// Status codes: 0 found; 1 invalid index; 2 endpoint blocked; 3 unreachable; 4 budget exhausted.
#[no_mangle]
pub extern "C" fn pg_nav_plan(start: u32, goal: u32, budget: u32) -> u32 {
    LAB.with(|l| {
        let mut l = l.borrow_mut();
        let route = l
            .current
            .route(start as usize, goal as usize, budget as usize);
        l.expanded = route.expanded as u32;
        l.path.clear();
        l.path.extend(route.cells.into_iter().map(|id| id as u16));
        match route.status {
            RouteStatus::Found => 0,
            RouteStatus::OutOfBounds => 1,
            RouteStatus::Blocked => 2,
            RouteStatus::Unreachable => 3,
            RouteStatus::BudgetExceeded => 4,
        }
    })
}
#[no_mangle]
pub extern "C" fn pg_nav_tiles() -> *const u8 {
    LAB.with(|l| l.borrow().tiles.as_ptr())
}
#[no_mangle]
pub extern "C" fn pg_nav_path() -> *const u16 {
    LAB.with(|l| l.borrow().path.as_ptr())
}
#[no_mangle]
pub extern "C" fn pg_nav_len() -> u32 {
    LAB.with(|l| l.borrow().path.len() as u32)
}
#[no_mangle]
pub extern "C" fn pg_nav_expanded() -> u32 {
    LAB.with(|l| l.borrow().expanded)
}
