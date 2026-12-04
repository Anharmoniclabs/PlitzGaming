//! Bounded four-connected A* on immutable row-major occupancy. A building occupies its lot cell.
use crate::{chunk, Chunk, Coord, CELLS, GENERATOR_VERSION};
use std::{cmp::Reverse, collections::BinaryHeap, sync::atomic::AtomicBool};

pub const MAX_CELLS: usize = 65_536;

#[derive(Clone, Debug)]
pub struct NavGrid {
    width: usize,
    height: usize,
    walls: Vec<bool>,
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum RouteStatus {
    Found,
    OutOfBounds,
    Blocked,
    Unreachable,
    BudgetExceeded,
}
#[derive(Debug, PartialEq, Eq)]
pub struct Route {
    pub status: RouteStatus,
    /// Row-major indices, including start and destination when the search succeeds.
    pub cells: Vec<usize>,
    /// Number of cells expanded during this search.
    pub expanded: usize,
}
impl Route {
    fn empty(status: RouteStatus, expanded: usize) -> Self {
        Self {
            status,
            expanded,
            cells: Vec::new(),
        }
    }
}
impl NavGrid {
    pub fn new(width: usize, height: usize) -> Option<Self> {
        let area = width.checked_mul(height)?;
        if !(1..=MAX_CELLS).contains(&area) {
            return None;
        }
        Some(Self {
            width,
            height,
            walls: vec![false; area],
        })
    }
    pub fn from_chunk(chunk: &Chunk) -> Self {
        let mut grid = Self::new(CELLS, CELLS).expect("generator dimensions");
        for parcel in &chunk.buildings {
            let (x, z) = (usize::from(parcel.x), usize::from(parcel.z));
            if let Some(id) = grid.index(x, z) {
                grid.walls[id] = true;
            }
        }
        grid
    }
    /// Synchronous cooking uses the same generator as World streaming, including on single-threaded WASM.
    pub fn generated_chunk(seed: u32, coord: Coord) -> Self {
        let chunk = chunk::generate(seed, coord, GENERATOR_VERSION, &AtomicBool::new(false))
            .expect("current generator and uncancelled request");
        Self::from_chunk(&chunk)
    }
    pub fn index(&self, x: usize, z: usize) -> Option<usize> {
        if x < self.width && z < self.height {
            Some(z * self.width + x)
        } else {
            None
        }
    }
    pub fn blocked(&self, id: usize) -> Option<bool> {
        self.walls.get(id).copied()
    }
    pub fn set_blocked(&mut self, id: usize, value: bool) -> bool {
        let Some(cell) = self.walls.get_mut(id) else {
            return false;
        };
        *cell = value;
        true
    }
    fn manhattan(&self, a: usize, b: usize) -> usize {
        (a % self.width).abs_diff(b % self.width) + (a / self.width).abs_diff(b / self.width)
    }
    /// Each edge has unit cost. Ties prefer least distance remaining, then lowest cell index.
    pub fn route(&self, start: usize, goal: usize, budget: usize) -> Route {
        let count = self.walls.len();
        if start >= count || goal >= count {
            return Route::empty(RouteStatus::OutOfBounds, 0);
        }
        if self.walls[start] || self.walls[goal] {
            return Route::empty(RouteStatus::Blocked, 0);
        }
        let mut cost = vec![usize::MAX; count];
        let mut parent = vec![usize::MAX; count];
        let mut queue = BinaryHeap::new();
        let mut expanded = 0;
        let h = self.manhattan(start, goal);
        queue.push(Reverse((h, h, start, 0usize)));
        cost[start] = 0;
        while let Some(Reverse((_, _, id, g))) = queue.pop() {
            if g != cost[id] {
                continue;
            }
            if expanded == budget {
                return Route::empty(RouteStatus::BudgetExceeded, expanded);
            }
            expanded += 1;
            if id == goal {
                let mut cells = vec![id];
                let mut cursor = id;
                while cursor != start {
                    cursor = parent[cursor];
                    cells.push(cursor);
                }
                cells.reverse();
                return Route {
                    status: RouteStatus::Found,
                    cells,
                    expanded,
                };
            }
            let x = id % self.width;
            let z = id / self.width;
            let adjacent = [
                x.checked_sub(1).and_then(|v| self.index(v, z)),
                self.index(x + 1, z),
                z.checked_sub(1).and_then(|v| self.index(x, v)),
                self.index(x, z + 1),
            ];
            for next in adjacent.into_iter().flatten() {
                let new_cost = g + 1;
                if !self.walls[next] && new_cost < cost[next] {
                    cost[next] = new_cost;
                    parent[next] = id;
                    let h = self.manhattan(next, goal);
                    queue.push(Reverse((new_cost + h, h, next, new_cost)));
                }
            }
        }
        Route::empty(RouteStatus::Unreachable, expanded)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn path_replans_through_gap_and_proves_exhaustion() {
        let mut g = NavGrid::new(5, 5).unwrap();
        for z in 0..4 {
            g.set_blocked(z * 5 + 2, true);
        }
        let route = g.route(0, 4, 25);
        assert_eq!(route.status, RouteStatus::Found);
        assert_eq!(route.cells.len(), 13);
        assert!(route.cells.contains(&22));
        assert_eq!(route, g.route(0, 4, 25));
        assert_eq!(
            g.route(0, 4, 2),
            Route::empty(RouteStatus::BudgetExceeded, 2)
        );
        g.set_blocked(22, true);
        assert_eq!(g.route(0, 4, 25).status, RouteStatus::Unreachable);
        assert_eq!(g.route(2, 4, 25).status, RouteStatus::Blocked);
        assert_eq!(g.route(99, 4, 25).status, RouteStatus::OutOfBounds);
        assert_eq!(g.route(0, 0, 1).cells, [0]);
        assert!(NavGrid::new(usize::MAX, 2).is_none());
    }
    #[test]
    fn routes_match_breadth_first_oracle_on_many_grids() {
        use std::collections::VecDeque;
        let mut rng = 54u32;
        for _ in 0..80 {
            let (w, h) = (8, 9);
            let n = w * h;
            let mut grid = NavGrid::new(w, h).unwrap();
            for i in 1..n - 1 {
                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                grid.set_blocked(i, rng >> 30 == 0);
            }
            let mut dist = vec![usize::MAX; n];
            dist[0] = 0;
            let mut todo = VecDeque::from([0]);
            while let Some(i) = todo.pop_front() {
                for (dx, dz) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    let (x, z) = ((i % w) as i32 + dx, (i / w) as i32 + dz);
                    if x < 0 || z < 0 || x >= w as i32 || z >= h as i32 {
                        continue;
                    }
                    let j = z as usize * w + x as usize;
                    if !grid.blocked(j).unwrap() && dist[j] == usize::MAX {
                        dist[j] = dist[i] + 1;
                        todo.push_back(j);
                    }
                }
            }
            let r = grid.route(0, n - 1, n);
            if dist[n - 1] == usize::MAX {
                assert_eq!(r.status, RouteStatus::Unreachable);
            } else {
                assert_eq!(r.status, RouteStatus::Found);
                assert_eq!(r.cells.len(), dist[n - 1] + 1);
                assert!(r.cells.windows(2).all(|p| grid.manhattan(p[0], p[1]) == 1));
            }
        }
    }
}
