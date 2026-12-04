//! Bounded procedural world streaming with deterministic publication at simulation ticks.
mod chunk;
pub mod entities;
pub mod navigation;
mod pool;
pub use chunk::{Building, Chunk, Coord, GenerateError, CELLS, GENERATOR_VERSION};
use entities::Entities;
pub use entities::Entity;
use pool::{Done, Pool, Work};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{RecvTimeoutError, TryRecvError, TrySendError},
    Arc,
};
use std::{
    collections::{BTreeMap, VecDeque},
    io,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Loaded {
        coord: Coord,
        entity: Entity,
        stamp: u64,
    },
    Failed {
        coord: Coord,
        error: GenerateError,
    },
    Unloaded {
        coord: Coord,
    },
}
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum StreamError {
    Capacity,
    Busy,
    PastTick,
    Unavailable,
    TimedOut,
    TicketsExhausted,
}
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Progress {
    Committed,
    Waiting { tick: u64 },
}
struct Entry {
    entity: Option<Entity>,
    ticket: Option<u64>,
}
struct Pending {
    coord: Coord,
    at: u64,
    cancel: Arc<AtomicBool>,
    data: Option<Result<Chunk, GenerateError>>,
}
pub struct World {
    pool: Pool,
    entities: Entities<Arc<Chunk>>,
    entries: BTreeMap<Coord, Entry>,
    requests: BTreeMap<u64, Pending>,
    events: VecDeque<Event>,
    capacity: usize,
    outstanding: usize,
    next_ticket: u64,
    committed: u64,
    dropped_events: u64,
    stale_results: u64,
}
impl World {
    /// Capacity bounds the number of coordinates, outstanding jobs and retained events.
    pub fn new(seed: u32, workers: usize, capacity: usize) -> io::Result<Self> {
        if !(1..=32).contains(&workers) || !(1..=4096).contains(&capacity) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "workers must be 1..=32 and capacity 1..=4096",
            ));
        }
        Ok(Self {
            pool: Pool::new(seed, workers, capacity)?,
            entities: Entities::with_capacity(capacity),
            entries: BTreeMap::new(),
            requests: BTreeMap::new(),
            events: VecDeque::new(),
            capacity,
            outstanding: 0,
            next_ticket: 0,
            committed: 0,
            dropped_events: 0,
            stale_results: 0,
        })
    }
    pub fn entity(&self, coord: Coord) -> Option<Entity> {
        self.entries.get(&coord)?.entity
    }
    pub fn asset(&self, id: Entity) -> Option<Arc<Chunk>> {
        self.entities.get(id).cloned()
    }
    pub fn tick(&self) -> u64 {
        self.committed
    }
    pub fn pop_event(&mut self) -> Option<Event> {
        self.events.pop_front()
    }
    pub fn dropped_events(&self) -> u64 {
        self.dropped_events
    }
    pub fn stale_results(&self) -> u64 {
        self.stale_results
    }
    fn emit(&mut self, event: Event) {
        if self.events.len() == self.capacity {
            self.events.pop_front();
            self.dropped_events += 1;
        }
        self.events.push_back(event);
    }
    pub fn request(
        &mut self,
        coord: Coord,
        version: u32,
        publish_tick: u64,
    ) -> Result<(), StreamError> {
        self.poll()?;
        if publish_tick <= self.committed {
            return Err(StreamError::PastTick);
        }
        if !self.entries.contains_key(&coord) && self.entries.len() >= self.capacity {
            return Err(StreamError::Capacity);
        }
        if self.outstanding >= self.capacity {
            return Err(StreamError::Busy);
        }
        let ticket = self
            .next_ticket
            .checked_add(1)
            .ok_or(StreamError::TicketsExhausted)?;
        let cancel = Arc::new(AtomicBool::new(false));
        self.pool
            .submit(Work {
                ticket,
                coord,
                version,
                cancelled: Arc::clone(&cancel),
            })
            .map_err(|e| match e {
                TrySendError::Full(_) => StreamError::Busy,
                TrySendError::Disconnected(_) => StreamError::Unavailable,
            })?;
        self.next_ticket = ticket;
        self.outstanding += 1;
        let entry = self.entries.entry(coord).or_insert(Entry {
            entity: None,
            ticket: None,
        });
        if let Some(old) = entry.ticket.replace(ticket) {
            self.cancel(old);
        }
        self.requests.insert(
            ticket,
            Pending {
                coord,
                at: publish_tick,
                cancel,
                data: None,
            },
        );
        Ok(())
    }
    fn cancel(&mut self, ticket: u64) {
        if let Some(old) = self.requests.remove(&ticket) {
            old.cancel.store(true, Ordering::Relaxed);
        }
    }
    /// Unload at an authoritative command boundary. All retained Arc handles stay usable.
    pub fn unload(&mut self, coord: Coord) -> bool {
        let Some(entry) = self.entries.remove(&coord) else {
            return false;
        };
        if let Some(ticket) = entry.ticket {
            self.cancel(ticket);
        }
        if let Some(id) = entry.entity {
            self.entities.remove(id);
        }
        self.emit(Event::Unloaded { coord });
        true
    }
    fn received(&mut self, done: Done) {
        self.outstanding -= 1;
        if let Some(request) = self.requests.get_mut(&done.ticket) {
            request.data = Some(done.data)
        } else {
            self.stale_results += 1
        }
    }
    fn poll(&mut self) -> Result<(), StreamError> {
        loop {
            match self.pool.results.try_recv() {
                Ok(done) => self.received(done),
                Err(TryRecvError::Empty) => return Ok(()),
                Err(TryRecvError::Disconnected) => return Err(StreamError::Unavailable),
            }
        }
    }
    /// A target tick publishes all due jobs in (tick, coordinate) order once they are ready.
    /// A Waiting result leaves the last committed tick and the visible world intact.
    pub fn advance_to(&mut self, tick: u64) -> Result<Progress, StreamError> {
        if tick < self.committed {
            return Err(StreamError::PastTick);
        }
        self.poll()?;
        let mut due: Vec<_> = self
            .requests
            .iter()
            .filter(|(_, r)| r.at <= tick)
            .map(|(id, r)| (r.at, r.coord, *id))
            .collect();
        due.sort_unstable();
        for &(at, _, id) in &due {
            if self.requests[&id].data.is_none() {
                return Ok(Progress::Waiting { tick: at });
            }
        }
        for (_, coord, id) in due {
            let resolved = self
                .requests
                .remove(&id)
                .expect("due request")
                .data
                .expect("ready result");
            let entry = self.entries.get_mut(&coord).expect("requested coordinate");
            entry.ticket = None;
            match resolved {
                Ok(chunk) => {
                    let stamp = chunk.digest();
                    let chunk = Arc::new(chunk);
                    let entity = match entry.entity {
                        Some(e) => {
                            self.entities.replace(e, chunk).expect("live entity");
                            e
                        }
                        None => {
                            let e = self
                                .entities
                                .insert(chunk)
                                .expect("coordinate capacity reserved");
                            entry.entity = Some(e);
                            e
                        }
                    };
                    self.emit(Event::Loaded {
                        coord,
                        entity,
                        stamp,
                    });
                }
                Err(error) => {
                    if entry.entity.is_none() {
                        self.entries.remove(&coord);
                    }
                    self.emit(Event::Failed { coord, error });
                }
            }
        }
        self.committed = tick;
        Ok(Progress::Committed)
    }
    pub fn wait_to(&mut self, tick: u64, timeout: Duration) -> Result<(), StreamError> {
        let start = Instant::now();
        while let Progress::Waiting { .. } = self.advance_to(tick)? {
            let remaining = timeout
                .checked_sub(start.elapsed())
                .ok_or(StreamError::TimedOut)?;
            let done = self
                .pool
                .results
                .recv_timeout(remaining)
                .map_err(|e| match e {
                    RecvTimeoutError::Timeout => StreamError::TimedOut,
                    RecvTimeoutError::Disconnected => StreamError::Unavailable,
                })?;
            self.received(done);
        }
        Ok(())
    }
}
