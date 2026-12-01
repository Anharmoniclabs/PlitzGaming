//! Compact, little-endian datagrams. Unknown versions and incorrect lengths are ignored.
use engine_core::SAVE_BYTES;
pub const MAX_RACERS: usize = 8;
pub const MAX_PACKET: usize = 512;
const MAGIC: &[u8; 4] = b"PLZ\x02";
const HELLO: u8 = 1;
const WELCOME: u8 = 2;
const INPUT: u8 = 3;
const SNAPSHOT: u8 = 4;
const LEAVE: u8 = 5;
const BASELINE: u8 = 6;
const _: () = assert!(21 + SAVE_BYTES <= MAX_PACKET);
const RACER_BYTES: usize = 24;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Controls {
    /// -127 is full left and 127 is full right.
    pub steer: i8,
    /// Bits 0, 1 and 2 are throttle, brake and boost.
    pub buttons: u8,
}
#[derive(Clone, Debug, PartialEq)]
pub struct RacerState {
    pub id: u32,
    pub applied_input: u32,
    pub lateral: f32,
    pub distance: f32,
    pub heading: f32,
    pub speed: f32,
}
#[derive(Clone, Debug, PartialEq)]
pub enum ClientPacket {
    Hello {
        nonce: u32,
    },
    Input {
        id: u32,
        seq: u32,
        controls: Controls,
    },
    Leave {
        id: u32,
    },
}
#[derive(Clone, Debug, PartialEq)]
pub enum ServerPacket {
    Welcome {
        nonce: u32,
        id: u32,
        seed: u32,
    },
    Snapshot {
        tick: u64,
        racers: Vec<RacerState>,
    },
    Baseline {
        tick: u64,
        id: u32,
        seq: u32,
        save: [u8; SAVE_BYTES],
    },
}
fn header(kind: u8) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(16 + MAX_RACERS * RACER_BYTES);
    bytes.extend_from_slice(MAGIC);
    bytes.push(kind);
    bytes
}
fn kind(bytes: &[u8]) -> Option<u8> {
    (bytes.get(..4)? == MAGIC).then_some(*bytes.get(4)?)
}
fn u32_at(bytes: &[u8], pos: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(pos..pos + 4)?.try_into().ok()?,
    ))
}
impl ClientPacket {
    pub fn encode(&self) -> Vec<u8> {
        match *self {
            Self::Hello { nonce } => {
                let mut b = header(HELLO);
                b.extend(nonce.to_le_bytes());
                b
            }
            Self::Leave { id } => {
                let mut b = header(LEAVE);
                b.extend(id.to_le_bytes());
                b
            }
            Self::Input { id, seq, controls } => {
                let mut b = header(INPUT);
                b.extend(id.to_le_bytes());
                b.extend(seq.to_le_bytes());
                b.extend([controls.steer as u8, controls.buttons]);
                b
            }
        }
    }
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        match (kind(bytes)?, bytes.len()) {
            (HELLO, 9) => Some(Self::Hello {
                nonce: u32_at(bytes, 5)?,
            }),
            (LEAVE, 9) => Some(Self::Leave {
                id: u32_at(bytes, 5)?,
            }),
            (INPUT, 15) if bytes[13] != 128 && bytes[14] & !7 == 0 => Some(Self::Input {
                id: u32_at(bytes, 5)?,
                seq: u32_at(bytes, 9)?,
                controls: Controls {
                    steer: bytes[13] as i8,
                    buttons: bytes[14],
                },
            }),
            _ => None,
        }
    }
}
impl ServerPacket {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Welcome { nonce, id, seed } => {
                let mut b = header(WELCOME);
                for value in [nonce, id, seed] {
                    b.extend(value.to_le_bytes());
                }
                b
            }
            Self::Baseline {
                tick,
                id,
                seq,
                save,
            } => {
                let mut b = header(BASELINE);
                b.extend(tick.to_le_bytes());
                b.extend(id.to_le_bytes());
                b.extend(seq.to_le_bytes());
                b.extend(save);
                b
            }
            Self::Snapshot { tick, racers } => {
                assert!(racers.len() <= MAX_RACERS);
                let mut b = header(SNAPSHOT);
                b.extend(tick.to_le_bytes());
                b.push(racers.len() as u8);
                for r in racers {
                    b.extend(r.id.to_le_bytes());
                    b.extend(r.applied_input.to_le_bytes());
                    for value in [r.lateral, r.distance, r.heading, r.speed] {
                        b.extend(value.to_le_bytes());
                    }
                }
                b
            }
        }
    }
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        match (kind(bytes)?, bytes.len()) {
            (BASELINE, n) if n == 21 + SAVE_BYTES => Some(Self::Baseline {
                tick: u64::from_le_bytes(bytes[5..13].try_into().ok()?),
                id: u32_at(bytes, 13)?,
                seq: u32_at(bytes, 17)?,
                save: bytes[21..].try_into().ok()?,
            }),
            (WELCOME, 17) => Some(Self::Welcome {
                nonce: u32_at(bytes, 5)?,
                id: u32_at(bytes, 9)?,
                seed: u32_at(bytes, 13)?,
            }),
            (SNAPSHOT, n) if n >= 14 => {
                let count = bytes[13] as usize;
                if count > MAX_RACERS || n != 14 + count * RACER_BYTES {
                    return None;
                }
                let tick = u64::from_le_bytes(bytes[5..13].try_into().ok()?);
                let mut racers = Vec::with_capacity(count);
                for b in bytes[14..].chunks_exact(RACER_BYTES) {
                    let read_float = |pos| {
                        let v = f32::from_bits(u32_at(b, pos)?);
                        v.is_finite().then_some(v)
                    };
                    racers.push(RacerState {
                        id: u32_at(b, 0)?,
                        applied_input: u32_at(b, 4)?,
                        lateral: read_float(8)?,
                        distance: read_float(12)?,
                        heading: read_float(16)?,
                        speed: read_float(20)?,
                    });
                }
                Some(Self::Snapshot { tick, racers })
            }
            _ => None,
        }
    }
}
