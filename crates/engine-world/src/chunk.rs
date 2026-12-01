use std::sync::atomic::{AtomicBool, Ordering};
pub const CELLS: usize = 16;
const SIDE: usize = CELLS + 1;
pub const GENERATOR_VERSION: u32 = 1;
#[derive(Clone, Copy, Debug, Ord, PartialOrd, Eq, PartialEq, Hash)]
pub struct Coord(pub i32, pub i32);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Building {
    pub x: u8,
    pub z: u8,
    pub height_m: u8,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chunk {
    pub coord: Coord,
    pub version: u32,
    heights_cm: Box<[i16; SIDE * SIDE]>,
    pub buildings: Vec<Building>,
}
impl Chunk {
    /// Ground height at a local grid vertex in centimeters, including the outer border.
    pub fn height_cm(&self, x: usize, z: usize) -> Option<i16> {
        if x > CELLS || z > CELLS {
            return None;
        }
        self.heights_cm.get(z * SIDE + x).copied()
    }
    /// Stable content stamp for replay and cache comparisons within this format version.
    pub fn digest(&self) -> u64 {
        let mut h = 0xcbf29ce484222325u64;
        let mut bytes = |data: &[u8]| {
            for &b in data {
                h = (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
            }
        };
        bytes(&self.coord.0.to_le_bytes());
        bytes(&self.coord.1.to_le_bytes());
        bytes(&self.version.to_le_bytes());
        for v in self.heights_cm.iter() {
            bytes(&v.to_le_bytes())
        }
        for b in &self.buildings {
            bytes(&[b.x, b.z, b.height_m])
        }
        h
    }
}
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum GenerateError {
    UnsupportedVersion(u32),
    Cancelled,
}
fn sample(seed: u32, x: i64, z: i64) -> u32 {
    let mut v = (x as u64).wrapping_mul(0x9e3779b185ebca87)
        ^ (z as u64).wrapping_mul(0xc2b2ae3d27d4eb4f)
        ^ u64::from(seed);
    v ^= v >> 30;
    v = v.wrapping_mul(0xbf58476d1ce4e5b9);
    v ^= v >> 27;
    v = v.wrapping_mul(0x94d049bb133111eb);
    (v ^ (v >> 31)) as u32
}
pub(crate) fn generate(
    seed: u32,
    coord: Coord,
    version: u32,
    cancelled: &AtomicBool,
) -> Result<Chunk, GenerateError> {
    if version != GENERATOR_VERSION {
        return Err(GenerateError::UnsupportedVersion(version));
    }
    let mut heights_cm = Box::new([0; SIDE * SIDE]);
    let mut buildings = Vec::new();
    for z in 0..SIDE {
        if cancelled.load(Ordering::Relaxed) {
            return Err(GenerateError::Cancelled);
        }
        for x in 0..SIDE {
            let gx = i64::from(coord.0) * CELLS as i64 + x as i64;
            let gz = i64::from(coord.1) * CELLS as i64 + z as i64;
            let h = sample(seed, gx, gz);
            // The same integer world vertex is sampled on both sides of every edge.
            heights_cm[z * SIDE + x] = (h % 21) as i16 - 10;
            // Four-cell blocks leave regular city streets; boundary vertices own no lots.
            if z < CELLS && x < CELLS && gx.rem_euclid(4) == 2 && gz.rem_euclid(4) == 2 {
                buildings.push(Building {
                    x: x as u8,
                    z: z as u8,
                    height_m: 6 + ((h >> 8) % 48) as u8,
                });
            }
        }
    }
    Ok(Chunk {
        coord,
        version,
        heights_cm,
        buildings,
    })
}
