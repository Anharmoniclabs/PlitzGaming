//! Portable save format: magic, schema, course fingerprint, little-endian u32
//! fields/IEEE f32 bit patterns, rival state in ID order, and an FNV-1a checksum.
//! Loading is transactional: validation finishes before replacing live state.
use super::{Game, Rival, BODY_LIMIT, FINISH_DISTANCE, HZ, OPPONENT_COUNT};
use engine_runtime::Course;

const VERSION: u32 = 1;
const MAGIC: u32 = u32::from_le_bytes(*b"PLTZ");
pub const SAVE_BYTES: usize = (24 + OPPONENT_COUNT * 5) * 4;

#[derive(Debug, PartialEq, Eq)]
pub enum SaveError {
    Length,
    Checksum,
    Version,
    WrongCourse,
    InvalidState,
}

pub(crate) fn checksum(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811c_9dc5u32, |acc, byte| {
        (acc ^ u32::from(*byte)).wrapping_mul(16_777_619)
    })
}

fn course_tag(course: &Course) -> u32 {
    let mut tag = 0x811c_9dc5u32;
    let mut fold = |word: u32| {
        for byte in word.to_le_bytes() {
            tag = (tag ^ u32::from(byte)).wrapping_mul(16_777_619);
        }
    };
    fold(course.length.to_bits());
    for pad in &course.pads {
        fold(pad.id);
        fold(pad.s.to_bits());
        fold(pad.lateral.to_bits());
        fold(pad.half_width.to_bits());
        fold(pad.charge.to_bits());
    }
    tag
}

impl Game {
    pub fn save_bytes(&self) -> [u8; SAVE_BYTES] {
        let mut bytes = [0u8; SAVE_BYTES];
        let mut i = 0;
        let mut word = |v: u32| {
            bytes[i..i + 4].copy_from_slice(&v.to_le_bytes());
            i += 4;
        };
        for v in [
            MAGIC,
            VERSION,
            course_tag(&self.course),
            self.seed,
            self.ticks,
            self.lap_start,
            self.last_lap_ticks,
            self.best_lap_ticks,
            self.phase,
            self.events,
        ] {
            word(v);
        }
        for v in [
            self.distance,
            self.speed,
            self.lateral,
            self.lateral_speed,
            self.steer,
            self.bank,
            self.yaw,
            self.heave,
            self.heave_speed,
            self.charge,
        ] {
            word(v.to_bits());
        }
        word(u32::from(self.boosting));
        word(u32::from(self.boost_depleted));
        word(self.contact_cooldown);
        for r in &self.rivals {
            for v in [r.distance, r.lateral, r.speed, r.cruise, r.phase] {
                word(v.to_bits());
            }
        }
        debug_assert_eq!(i, SAVE_BYTES - 4);
        let sum = checksum(&bytes[..i]);
        bytes[i..].copy_from_slice(&sum.to_le_bytes());
        bytes
    }

    pub fn restore_bytes(&mut self, bytes: &[u8]) -> Result<(), SaveError> {
        if bytes.len() != SAVE_BYTES {
            return Err(SaveError::Length);
        }
        let end = SAVE_BYTES - 4;
        if checksum(&bytes[..end]).to_le_bytes() != bytes[end..] {
            return Err(SaveError::Checksum);
        }
        let mut words = bytes[..end]
            .chunks_exact(4)
            .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]));
        // The length check above and the fixed schema guarantee the exact word count.
        let mut word = || words.next().expect("fixed-size save schema");
        if word() != MAGIC || word() != VERSION {
            return Err(SaveError::Version);
        }
        if word() != course_tag(&self.course) {
            return Err(SaveError::WrongCourse);
        }
        let mut restored = self.clone();
        restored.seed = word();
        restored.ticks = word();
        restored.lap_start = word();
        restored.last_lap_ticks = word();
        restored.best_lap_ticks = word();
        restored.phase = word();
        restored.events = word();
        let mut finite = |lo: f32, hi: f32| -> Result<f32, SaveError> {
            let value = f32::from_bits(word());
            if (lo..=hi).contains(&value) {
                Ok(value)
            } else {
                Err(SaveError::InvalidState)
            }
        };
        restored.distance = finite(0.0, FINISH_DISTANCE)?;
        restored.speed = finite(0.0, 116.0)?;
        restored.lateral = finite(-BODY_LIMIT, BODY_LIMIT)?;
        restored.lateral_speed = finite(-35.0, 35.0)?;
        restored.steer = finite(-1.0, 1.0)?;
        restored.bank = finite(-1.0, 1.0)?;
        restored.yaw = finite(-1.0, 1.0)?;
        restored.heave = finite(-10.0, 10.0)?;
        restored.heave_speed = finite(-10.0, 10.0)?;
        restored.charge = finite(0.0, 1.0)?;
        let mut flag = || match word() {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(SaveError::InvalidState),
        };
        restored.boosting = flag()?;
        restored.boost_depleted = flag()?;
        restored.contact_cooldown = word();
        for r in &mut restored.rivals {
            let mut value = || f32::from_bits(word());
            *r = Rival {
                distance: value(),
                lateral: value(),
                speed: value(),
                cruise: value(),
                phase: value(),
            };
            if !(0.0..=FINISH_DISTANCE).contains(&r.distance)
                || !(-BODY_LIMIT..=BODY_LIMIT).contains(&r.lateral)
                || !(0.0..=116.0).contains(&r.speed)
                || !(55.0..=85.0).contains(&r.cruise)
                || !(0.0..=1.0).contains(&r.phase)
            {
                return Err(SaveError::InvalidState);
            }
        }
        if restored.phase > 2
            || restored.events > 31
            || restored.contact_cooldown > HZ / 3
            || restored.ticks == u32::MAX
            || restored.lap_start > restored.ticks
            || restored.last_lap_ticks > restored.ticks
            || restored.best_lap_ticks > restored.ticks
            || ((restored.phase == 2) != (restored.distance == FINISH_DISTANCE))
        {
            return Err(SaveError::InvalidState);
        }
        *self = restored;
        Ok(())
    }
}
