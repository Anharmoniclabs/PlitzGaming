//! Bounded, transactional general 3D rig ABI. Separate from the racing fixture.
use engine_animation::spatial::{
    Channel, Clip, Interpolation, LocalTransform, Matrix, Node, Path, Rig, Trs, MAX_KEYS, MAX_NODES,
};
use std::cell::RefCell;
const CAPACITY: usize = 16 * 1024 * 1024;
const MAGIC: u32 = 0x33475250; // PRG3, little endian
struct Host {
    transfer: Vec<u8>,
    rig: Option<Rig>,
    clip: Option<Clip>,
    frame: Vec<Matrix>,
}
impl Host {
    fn new() -> Self {
        Self {
            transfer: vec![0; CAPACITY],
            rig: None,
            clip: None,
            frame: Vec::new(),
        }
    }
}
thread_local! { static HOST:RefCell<Host>=RefCell::new(Host::new()); }
struct Reader<'a> {
    bytes: &'a [u8],
    offset: usize,
}
impl Reader<'_> {
    fn u32(&mut self) -> Result<u32, ()> {
        let b = self.bytes.get(self.offset..self.offset + 4).ok_or(())?;
        self.offset += 4;
        Ok(u32::from_le_bytes(b.try_into().map_err(|_| ())?))
    }
    fn f32(&mut self) -> Result<f32, ()> {
        Ok(f32::from_bits(self.u32()?))
    }
    fn floats(&mut self, n: usize) -> Result<Vec<f32>, ()> {
        if n > self.bytes.len().saturating_sub(self.offset) / 4 {
            return Err(());
        }
        (0..n).map(|_| self.f32()).collect()
    }
}
fn decode(bytes: &[u8]) -> Result<(Rig, Clip), ()> {
    let mut input = Reader { bytes, offset: 0 };
    if input.u32()? != MAGIC {
        return Err(());
    }
    let count = input.u32()? as usize;
    let channel_count = input.u32()? as usize;
    if count == 0 || count > MAX_NODES || channel_count > count * 3 {
        return Err(());
    }
    let mut nodes = Vec::with_capacity(count);
    for _ in 0..count {
        let parent = input.u32()?;
        let kind = input.u32()?;
        let values = input.floats(16)?;
        let local = match kind {
            0 => LocalTransform::Trs(Trs {
                translation: values[..3].try_into().map_err(|_| ())?,
                rotation: values[3..7].try_into().map_err(|_| ())?,
                scale: values[7..10].try_into().map_err(|_| ())?,
            }),
            1 => LocalTransform::Matrix(values.try_into().map_err(|_| ())?),
            _ => return Err(()),
        };
        nodes.push(Node {
            parent: if parent == u32::MAX {
                None
            } else {
                Some(parent as usize)
            },
            local,
        });
    }
    let rig = Rig::new(nodes).map_err(|_| ())?;
    let mut channels = Vec::with_capacity(channel_count);
    let mut total_keys = 0;
    for _ in 0..channel_count {
        let node = input.u32()? as usize;
        let path = match input.u32()? {
            0 => Path::Translation,
            1 => Path::Rotation,
            2 => Path::Scale,
            _ => return Err(()),
        };
        let interpolation = match input.u32()? {
            0 => Interpolation::Linear,
            1 => Interpolation::Step,
            2 => Interpolation::CubicSpline,
            _ => return Err(()),
        };
        let count = input.u32()? as usize;
        total_keys += count;
        if total_keys > MAX_KEYS {
            return Err(());
        }
        let times = input.floats(count)?;
        let values = input.floats(
            count
                * path.width()
                * if interpolation == Interpolation::CubicSpline {
                    3
                } else {
                    1
                },
        )?;
        channels.push(Channel {
            node,
            path,
            interpolation,
            times,
            values,
        });
    }
    if input.offset != bytes.len() {
        return Err(());
    }
    let clip = Clip::new(&rig, channels).map_err(|_| ())?;
    Ok((rig, clip))
}
#[no_mangle]
pub extern "C" fn pg_rig3_abi_version() -> u32 {
    1
}
#[no_mangle]
pub extern "C" fn pg_rig3_transfer_capacity() -> usize {
    CAPACITY
}
#[no_mangle]
pub extern "C" fn pg_rig3_transfer_ptr() -> *mut u8 {
    HOST.with(|h| h.borrow_mut().transfer.as_mut_ptr())
}
/// Invalid replacements retain the previous loaded rig and clip.
#[no_mangle]
pub extern "C" fn pg_rig3_load(length: usize) -> u32 {
    HOST.with(|h| {
        let mut host = h.borrow_mut();
        if length > CAPACITY {
            return 0;
        }
        let Ok((rig, clip)) = decode(&host.transfer[..length]) else {
            return 0;
        };
        let frame = rig.sample(None, 0., 1., false);
        if frame.iter().flatten().any(|v| !v.is_finite()) {
            return 0;
        }
        host.frame = frame;
        host.rig = Some(rig);
        host.clip = Some(clip);
        1
    })
}
#[no_mangle]
pub extern "C" fn pg_rig3_node_count() -> usize {
    HOST.with(|h| h.borrow().rig.as_ref().map_or(0, |r| r.node_count()))
}
/// Pointer remains valid until the next load/sample on this instance. Copy before advancing.
/// Returns null on an absent rig or overflow, preserving the previous valid frame.
#[no_mangle]
pub extern "C" fn pg_rig3_sample(seconds: f32, blend: f32, looping: u32) -> *const f32 {
    HOST.with(|h| {
        let mut host = h.borrow_mut();
        let Some(rig) = &host.rig else {
            return std::ptr::null();
        };
        let frame = rig.sample(host.clip.as_ref(), seconds, blend, looping != 0);
        if frame.iter().flatten().any(|v| !v.is_finite()) {
            return std::ptr::null();
        }
        host.frame = frame;
        host.frame.as_ptr().cast()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Vec<u8> {
        let mut words = vec![MAGIC, 1, 0, u32::MAX, 0];
        let mut trs = [0.0f32; 16];
        trs[6] = 1.;
        trs[7..10].fill(1.);
        words.extend(trs.map(f32::to_bits));
        words.into_iter().flat_map(u32::to_le_bytes).collect()
    }
    #[test]
    fn binary_rejects_truncation_invalid_parent_and_nonfinite() {
        let bytes = fixture();
        assert!(decode(&bytes).is_ok());
        assert!(decode(&bytes[..bytes.len() - 1]).is_err());
        let mut bad = bytes.clone();
        bad[12..16].copy_from_slice(&1u32.to_le_bytes());
        assert!(decode(&bad).is_err());
        let mut bad = bytes;
        bad[20..24].copy_from_slice(&f32::NAN.to_le_bytes());
        assert!(decode(&bad).is_err());
    }
}
