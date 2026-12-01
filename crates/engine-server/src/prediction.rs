//! Prediction uses the actual engine for each unacknowledged input tick. Every
//! authoritative baseline is complete, so losing one introduces no delta dependency.
use crate::{
    drive,
    protocol::{ClientPacket, Controls, ServerPacket},
};
use engine_core::{Game, SaveError};
use std::collections::VecDeque;

pub const MAX_HISTORY: usize = 120;
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Correction {
    Ignored,
    Replayed(usize),
    FullResync,
}
pub struct Predictor {
    id: u32,
    next: u32,
    last_tick: Option<u64>,
    last_ack: u32,
    state: Game,
    history: VecDeque<(u32, Controls)>,
    resync: bool,
}
fn newer(a: u32, b: u32) -> bool {
    let delta = a.wrapping_sub(b);
    delta != 0 && delta < 1 << 31
}
impl Predictor {
    pub fn new(id: u32, seed: u32) -> Self {
        Self {
            id,
            next: 0,
            last_tick: None,
            last_ack: 0,
            state: Game::new(seed),
            history: VecDeque::with_capacity(MAX_HISTORY),
            resync: false,
        }
    }
    pub fn predicted(&self) -> &Game {
        &self.state
    }
    pub fn pending(&self) -> usize {
        self.history.len()
    }
    /// Record one 60 Hz control sample, predict locally and return the input datagram.
    pub fn input(&mut self, controls: Controls) -> ClientPacket {
        self.next = self.next.wrapping_add(1);
        if self.history.len() == MAX_HISTORY {
            self.history.clear();
            self.resync = true;
        }
        if !self.resync {
            self.history.push_back((self.next, controls));
            drive(&mut self.state, controls);
        }
        ClientPacket::Input {
            id: self.id,
            seq: self.next,
            controls,
        }
    }
    pub fn reconcile(&mut self, message: &ServerPacket) -> Result<Correction, SaveError> {
        let ServerPacket::Baseline {
            tick,
            id,
            seq,
            save,
        } = message
        else {
            return Ok(Correction::Ignored);
        };
        if *id != self.id
            || self.last_tick.is_some_and(|old| *tick <= old)
            || newer(*seq, self.next)
            || newer(self.last_ack, *seq)
        {
            return Ok(Correction::Ignored);
        }
        // The restore checks checksum, course and schema transactionally.
        self.state.restore_bytes(save)?;
        self.last_tick = Some(*tick);
        self.last_ack = *seq;
        if self.resync {
            self.resync = false;
            return Ok(Correction::FullResync);
        }
        while self.history.front().is_some_and(|(s, _)| !newer(*s, *seq)) {
            self.history.pop_front();
        }
        for &(_, input) in &self.history {
            drive(&mut self.state, input);
        }
        Ok(Correction::Replayed(self.history.len()))
    }
}
