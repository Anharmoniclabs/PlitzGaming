/// Portable on-disk course records use little-endian centimetres and thousandths.
/// Runtime records expose metres. The binary layout is independent of the Rust ABI.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pad {
    pub id: u32,
    pub s: f32,
    pub lateral: f32,
    pub half_width: f32,
    pub charge: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Course {
    pub length: f32,
    pub pads: Vec<Pad>,
}

pub const MAX_PADS: usize = 64;
const HEADER_BYTES: usize = 12;
const RECORD_BYTES: usize = 16;

fn checksum(bytes: &[u8]) -> u32 {
    // FNV-1a detects accidental file damage. It is not an authentication tag.
    bytes.iter().fold(2_166_136_261, |h, &b| {
        (h ^ u32::from(b)).wrapping_mul(16_777_619)
    })
}

fn u16_at(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

impl Course {
    pub fn validate(&self) -> Result<(), String> {
        if self.length != 3600.0 {
            return Err("This scene requires a 3600 m circuit".into());
        }
        if self.pads.len() > MAX_PADS {
            return Err(format!("A course can contain up to {MAX_PADS} pads"));
        }
        for (idx, p) in self.pads.iter().enumerate() {
            if p.id == 0 || self.pads[..idx].iter().any(|other| other.id == p.id) {
                return Err("Pad IDs must be unique positive integers".into());
            }
            if !(0.0..self.length).contains(&p.s)
                || (p.s * 100.0).round() >= self.length * 100.0
                || !(0.25..=4.0).contains(&p.half_width)
                || !p.lateral.is_finite()
                || p.lateral.abs() + p.half_width > 8.00001
                || !(0.001..=1.0).contains(&p.charge)
            {
                return Err(format!("Pad {} lies outside its allowed range", p.id));
            }
        }
        Ok(())
    }

    pub fn from_source(text: &str) -> Result<Self, String> {
        let mut length = None;
        let mut pads = Vec::new();
        for (line_no, raw) in text.lines().enumerate() {
            let line = raw.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let bad = || format!("Invalid course source on line {}", line_no + 1);
            if let Some(value) = line.strip_prefix("length=") {
                if length.is_some() {
                    return Err(bad());
                }
                length = Some(value.trim().parse().map_err(|_| bad())?);
                continue;
            }
            if pads.len() >= MAX_PADS {
                return Err(bad());
            }
            let values: Vec<_> = line.split(',').map(str::trim).collect();
            if values.len() != 5 {
                return Err(bad());
            }
            pads.push(Pad {
                id: values[0].parse().map_err(|_| bad())?,
                s: values[1].parse().map_err(|_| bad())?,
                lateral: values[2].parse().map_err(|_| bad())?,
                half_width: values[3].parse().map_err(|_| bad())?,
                charge: values[4].parse().map_err(|_| bad())?,
            });
        }
        let course = Self {
            length: length.ok_or("Missing course length")?,
            pads,
        };
        course.validate()?;
        Ok(course)
    }

    pub fn encode(&self) -> Result<Vec<u8>, String> {
        self.validate()?;
        let mut bytes = Vec::with_capacity(HEADER_BYTES + RECORD_BYTES * self.pads.len() + 4);
        bytes.extend_from_slice(b"PZTC");
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&(self.pads.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&((self.length * 100.).round() as u32).to_le_bytes());
        for p in &self.pads {
            bytes.extend_from_slice(&p.id.to_le_bytes());
            bytes.extend_from_slice(&((p.s * 100.).round() as u32).to_le_bytes());
            bytes.extend_from_slice(&((p.lateral * 100.).round() as i16).to_le_bytes());
            bytes.extend_from_slice(&((p.half_width * 100.).round() as u16).to_le_bytes());
            bytes.extend_from_slice(&((p.charge * 1000.).round() as u16).to_le_bytes());
            bytes.extend_from_slice(&0u16.to_le_bytes());
        }
        bytes.extend_from_slice(&checksum(&bytes).to_le_bytes());
        Ok(bytes)
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < HEADER_BYTES + 4 || &bytes[..4] != b"PZTC" || u16_at(bytes, 4) != 1 {
            return Err("Unrecognized course format or version".into());
        }
        let count = u16_at(bytes, 6) as usize;
        if count > MAX_PADS || bytes.len() != HEADER_BYTES + RECORD_BYTES * count + 4 {
            return Err("Invalid record count or course length".into());
        }
        let tail = bytes.len() - 4;
        if checksum(&bytes[..tail]) != u32_at(bytes, tail) {
            return Err("Course checksum failed".into());
        }
        let mut pads = Vec::with_capacity(count);
        for record in bytes[HEADER_BYTES..tail].chunks_exact(RECORD_BYTES) {
            if u16_at(record, 14) != 0 {
                return Err("Unknown pad flags".into());
            }
            pads.push(Pad {
                id: u32_at(record, 0),
                s: u32_at(record, 4) as f32 / 100.0,
                lateral: (u16_at(record, 8) as i16) as f32 / 100.0,
                half_width: u16_at(record, 10) as f32 / 100.0,
                charge: u16_at(record, 12) as f32 / 1000.0,
            });
        }
        let course = Self {
            length: u32_at(bytes, 8) as f32 / 100.0,
            pads,
        };
        course.validate()?;
        Ok(course)
    }
}
