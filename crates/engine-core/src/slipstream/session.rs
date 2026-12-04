//! Validated vehicle tuning, ordered trigger missions and versioned session saves.
use super::{Game, SaveError, SAVE_BYTES, TRACK_LENGTH};
use std::vec::Vec;

pub const CUSTOM_PROFILE: u32 = 3;
pub use engine_runtime::{Mission, MissionStatus, MAX_TARGETS};
pub const SESSION_MAX: usize = SAVE_BYTES + 64 + 4 * MAX_TARGETS;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Handling {
    pub id: u32,
    pub thrust: f32,
    pub boost_thrust: f32,
    pub brake: f32,
    pub steering: f32,
    pub drag: f32,
}
impl Handling {
    pub fn new(id: u32, values: [f32; 5]) -> Option<Self> {
        let [thrust, boost_thrust, brake, steering, drag] = values;
        if id > CUSTOM_PROFILE
            || !(5.0..=60.0).contains(&thrust)
            || !(0.0..=60.0).contains(&boost_thrust)
            || !(10.0..=100.0).contains(&brake)
            || !(0.4..=2.0).contains(&steering)
            || !(0.0005..=0.02).contains(&drag)
        {
            return None;
        }
        Some(Self {
            id,
            thrust,
            boost_thrust,
            brake,
            steering,
            drag,
        })
    }
    pub fn preset(id: u32) -> Option<Self> {
        for row in include_str!("../../../../assets/vehicles/handling.csv")
            .lines()
            .filter(|s| !s.starts_with('#') && !s.trim().is_empty())
        {
            let mut parts = row.split(',');
            let key = parts.next()?.parse::<u32>().ok()?;
            if key != id {
                continue;
            }
            let mut values = [0.0; 5];
            for value in &mut values {
                *value = parts.next()?.parse().ok()?;
            }
            if parts.next().is_some() {
                return None;
            }
            return Self::new(key, values);
        }
        None
    }
    pub fn values(self) -> [f32; 5] {
        [
            self.thrust,
            self.boost_thrust,
            self.brake,
            self.steering,
            self.drag,
        ]
    }
}

impl Game {
    pub fn profile(&self) -> Handling {
        self.handling
    }
    pub fn mission(&self) -> &Mission {
        &self.mission
    }
    pub fn clear_mission(&mut self) {
        self.mission = Mission::default();
    }
    pub fn set_profile(&mut self, profile: Handling) -> bool {
        if Handling::new(profile.id, profile.values()).is_none() {
            return false;
        }
        if profile.id != CUSTOM_PROFILE && Handling::preset(profile.id) != Some(profile) {
            return false;
        }
        self.handling = profile;
        true
    }
    pub fn start_mission(&mut self, ids: &[u32], deadline: u32) -> bool {
        if self.phase == 2
            || ids
                .iter()
                .any(|id| !self.course.pads.iter().any(|p| p.id == *id))
        {
            return false;
        }
        if let Some(m) = Mission::new(ids, deadline) {
            self.mission = m;
            true
        } else {
            false
        }
    }
    pub(crate) fn step_mission(&mut self, old: f32, new: f32, lateral_before: f32) {
        if self.mission.status != MissionStatus::Active {
            return;
        }
        // At most MAX_TARGETS points can be relevant in a tick; use a stack array.
        let mut hits = [(0.0, 0u32); MAX_TARGETS];
        let mut count = 0;
        if new > old {
            for id in &self.mission.targets[self.mission.progress..] {
                let Some(p) = self.course.pads.iter().find(|p| p.id == *id) else {
                    continue;
                };
                let lap = ((old - p.s) / TRACK_LENGTH).floor() + 1.0;
                let s = p.s + lap * TRACK_LENGTH;
                if s <= old || s > new {
                    continue;
                }
                let t = (s - old) / (new - old);
                let lateral = lateral_before + (self.lateral - lateral_before) * t;
                if (lateral - p.lateral).abs() <= p.half_width {
                    hits[count] = (s, *id);
                    count += 1;
                }
            }
        }
        hits[..count].sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut ids = [0u32; MAX_TARGETS];
        for (i, hit) in hits[..count].iter().enumerate() {
            ids[i] = hit.1;
        }
        self.mission.advance(&ids[..count]);
    }

    /// V2 session includes a v1 race snapshot, handling values and mission state.
    /// V1 files remain valid inputs with the original balanced, free-race settings.
    pub fn save_session(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(SESSION_MAX);
        out.extend_from_slice(b"PLS2");
        out.extend_from_slice(&self.save_bytes());
        let mut word = |w: u32| out.extend_from_slice(&w.to_le_bytes());
        word(2);
        word(self.handling.id);
        for n in self.handling.values() {
            word(n.to_bits());
        }
        word(self.mission.status as u32);
        word(self.mission.deadline);
        word(self.mission.elapsed);
        word(self.mission.progress as u32);
        word(self.mission.targets.len() as u32);
        for id in &self.mission.targets {
            word(*id);
        }
        let sum = super::save::checksum(&out);
        out.extend_from_slice(&sum.to_le_bytes());
        out
    }
    pub fn restore_session(&mut self, bytes: &[u8]) -> Result<(), SaveError> {
        let mut result = self.clone();
        if bytes.starts_with(b"PLTZ") {
            result.restore_bytes(bytes)?;
            result.handling = Handling::preset(0).expect("default handling");
            result.mission = Mission::default();
            *self = result;
            return Ok(());
        }
        const HEADER: usize = 4 + SAVE_BYTES;
        const MIN: usize = HEADER + 12 * 4 + 4;
        if bytes.len() < MIN || bytes.len() > SESSION_MAX || bytes.len() % 4 != 0 {
            return Err(SaveError::Length);
        }
        if !bytes.starts_with(b"PLS2") {
            return Err(SaveError::Version);
        }
        let end = bytes.len() - 4;
        if super::save::checksum(&bytes[..end]).to_le_bytes() != bytes[end..] {
            return Err(SaveError::Checksum);
        }
        result.restore_bytes(&bytes[4..HEADER])?;
        let words: Vec<u32> = bytes[HEADER..end]
            .chunks_exact(4)
            .map(|x| u32::from_le_bytes(x.try_into().unwrap()))
            .collect();
        if words[0] != 2 {
            return Err(SaveError::Version);
        }
        let tuning = Handling::new(
            words[1],
            core::array::from_fn(|i| f32::from_bits(words[i + 2])),
        )
        .ok_or(SaveError::InvalidState)?;
        if !result.set_profile(tuning) {
            return Err(SaveError::InvalidState);
        }
        let (status, deadline, elapsed, progress, count) = (
            words[7],
            words[8],
            words[9],
            words[10] as usize,
            words[11] as usize,
        );
        if count > MAX_TARGETS
            || words.len() != 12 + count
            || elapsed > deadline
            || progress > count
            || elapsed > result.ticks
        {
            return Err(SaveError::InvalidState);
        }
        let mut m = if status == 0 {
            if deadline != 0 || elapsed != 0 || progress != 0 || count != 0 {
                return Err(SaveError::InvalidState);
            }
            Mission::default()
        } else {
            let ids = &words[12..];
            if ids
                .iter()
                .any(|id| !result.course.pads.iter().any(|p| p.id == *id))
            {
                return Err(SaveError::WrongCourse);
            }
            Mission::new(ids, deadline).ok_or(SaveError::InvalidState)?
        };
        m.status = match status {
            0 => MissionStatus::Idle,
            1 if progress < count && elapsed < deadline => MissionStatus::Active,
            2 if progress == count && elapsed > 0 => MissionStatus::Complete,
            3 if progress < count && (elapsed == deadline || result.phase == 2) => {
                MissionStatus::Expired
            }
            _ => return Err(SaveError::InvalidState),
        };
        m.elapsed = elapsed;
        m.progress = progress;
        result.mission = m;
        *self = result;
        Ok(())
    }
}
