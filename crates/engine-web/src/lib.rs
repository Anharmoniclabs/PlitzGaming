//! Versioned numeric ABI for a browser instance. JavaScript only supplies controls,
//! copies import/export buffers and reads render snapshots. Each native thread or
//! WebAssembly instance owns a separate host, so callers never share a mutable game.
mod animation;
mod rig_host;
mod nav_host;
mod physics_lab;
mod script_host;
mod session_host;

use engine_core::{Game, Snapshot, OPPONENT_COUNT, SAVE_BYTES};
use engine_runtime::Course;
use std::cell::RefCell;

const ABI_VERSION: u32 = 1;
const HEADER: usize = 20;
const RIVAL_WORDS: usize = 5;
const SNAPSHOT_WORDS: usize = HEADER + RIVAL_WORDS * OPPONENT_COUNT;
const STAGING_BYTES: usize = 4096;
#[repr(C)]
struct PadFrame {
    id: u32,
    s: f32,
    lateral: f32,
    half_width: f32,
    charge: f32,
}
const _: () = assert!(std::mem::size_of::<PadFrame>() == 20);
const _: () = assert!(SAVE_BYTES <= STAGING_BYTES);

struct Host {
    game: Game,
    frame: [f32; SNAPSHOT_WORDS],
    pads: Vec<PadFrame>,
    transfer: [u8; STAGING_BYTES],
}

impl Host {
    fn new(seed: u32) -> Self {
        Self {
            game: Game::new(seed),
            frame: [0.0; SNAPSHOT_WORDS],
            pads: Vec::new(),
            transfer: [0; STAGING_BYTES],
        }
    }

    fn reset(&mut self, seed: u32) {
        let previous_course = self.game.course.clone();
        self.game = Game::new(seed);
        self.game.course = previous_course;
    }

    fn write_snapshot(&mut self, state: Snapshot) {
        self.frame[..HEADER].copy_from_slice(&[
            state.s,
            state.distance,
            state.lateral,
            state.speed,
            state.lap as f32,
            state.time,
            state.boost,
            state.roll,
            state.y,
            state.steer,
            u32::from(state.finished) as f32,
            state.events as f32,
            state.place as f32,
            state.phase as f32,
            state.last_lap,
            state.best_lap,
            state.lap_time,
            state.yaw,
            state.ticks as f32,
            state.visible as f32,
        ]);
        for (words, rival) in self.frame[HEADER..]
            .chunks_exact_mut(RIVAL_WORDS)
            .zip(state.opponents)
        {
            words.copy_from_slice(&[
                rival.s,
                rival.lateral,
                rival.speed,
                rival.id as f32,
                rival.distance,
            ]);
        }
    }
}

thread_local! {
    static HOST: RefCell<Host> = RefCell::new(Host::new(1));
}

#[no_mangle]
pub extern "C" fn pg_abi_version() -> u32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn pg_reset(seed: u32) {
    HOST.with(|host| host.borrow_mut().reset(seed));
}

#[no_mangle]
pub extern "C" fn pg_step(throttle: f32, steer: f32, brake: f32, boost: u32) {
    HOST.with(|host| {
        host.borrow_mut()
            .game
            .step(throttle, steer, brake, boost != 0)
    });
}

#[no_mangle]
pub extern "C" fn pg_pause(paused: u32) {
    HOST.with(|host| host.borrow_mut().game.set_paused(paused != 0));
}

#[no_mangle]
pub extern "C" fn pg_snapshot_len() -> usize {
    SNAPSHOT_WORDS
}

/// View is read-only and valid on this thread until the next snapshot call.
/// JS recreates the view after potential WebAssembly memory growth.
#[no_mangle]
pub extern "C" fn pg_snapshot_ptr() -> *const f32 {
    HOST.with(|host| {
        let mut host = host.borrow_mut();
        let snapshot = host.game.snapshot();
        host.write_snapshot(snapshot);
        host.frame.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn pg_track_curve(distance: f32) -> f32 {
    engine_core::track_curve(distance)
}

#[no_mangle]
pub extern "C" fn pg_track_height(distance: f32) -> f32 {
    engine_core::track_height(distance)
}

#[no_mangle]
pub extern "C" fn pg_track_bank(distance: f32) -> f32 {
    engine_core::track_bank(distance)
}

#[no_mangle]
pub extern "C" fn pg_transfer_capacity() -> usize {
    STAGING_BYTES
}

/// Copies go through the host-owned fixed buffer, avoiding raw input pointers from JS.
#[no_mangle]
pub extern "C" fn pg_transfer_ptr() -> *mut u8 {
    HOST.with(|host| host.borrow_mut().transfer.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn pg_save() -> usize {
    HOST.with(|host| {
        let mut host = host.borrow_mut();
        let bytes = host.game.save_bytes();
        host.transfer[..SAVE_BYTES].copy_from_slice(&bytes);
        SAVE_BYTES
    })
}

#[no_mangle]
pub extern "C" fn pg_restore(len: usize) -> u32 {
    if len != SAVE_BYTES {
        return 0;
    }
    HOST.with(|host| {
        let mut host = host.borrow_mut();
        let Host { game, transfer, .. } = &mut *host;
        u32::from(game.restore_bytes(&transfer[..len]).is_ok())
    })
}

#[no_mangle]
pub extern "C" fn pg_course_replace(len: usize) -> u32 {
    if len > STAGING_BYTES {
        return 0;
    }
    HOST.with(|host| {
        let mut host = host.borrow_mut();
        let Ok(course) = Course::decode(&host.transfer[..len]) else {
            return 0;
        };
        host.game.course = course;
        host.game.restart();
        1
    })
}

#[no_mangle]
pub extern "C" fn pg_pad_count() -> usize {
    HOST.with(|host| host.borrow().game.course.pads.len())
}

#[no_mangle]
pub extern "C" fn pg_pads_ptr() -> *const u8 {
    HOST.with(|host| {
        let mut host = host.borrow_mut();
        let Host { game, pads, .. } = &mut *host;
        pads.clear();
        pads.extend(game.course.pads.iter().map(|pad| PadFrame {
            id: pad.id,
            s: pad.s,
            lateral: pad.lateral,
            half_width: pad.half_width,
            charge: pad.charge,
        }));
        pads.as_ptr().cast()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numeric_abi_advances_simulation_and_pauses() {
        pg_reset(99);
        assert_eq!(pg_abi_version(), 1);
        assert_eq!(pg_snapshot_len(), 40);
        for _ in 0..60 {
            pg_step(1.0, 0.0, 0.0, 0);
        }
        let frame =
            unsafe { std::slice::from_raw_parts(pg_snapshot_ptr(), pg_snapshot_len()) }.to_vec();
        assert_eq!(frame[18], 60.0);
        assert!(frame[1] > 0.0 && frame[3] > 0.0);
        assert_eq!(frame[4], 1.0);
        pg_pause(1);
        pg_step(1.0, 0.0, 0.0, 0);
        let paused = unsafe { std::slice::from_raw_parts(pg_snapshot_ptr(), pg_snapshot_len()) };
        assert_eq!(paused[18], 60.0);
        assert_eq!(paused[13], 1.0);
    }

    #[test]
    fn rejected_import_does_not_mutate_active_game() {
        pg_reset(11);
        let expected = pg_save();
        let saved = unsafe { std::slice::from_raw_parts(pg_transfer_ptr(), expected) }.to_vec();
        assert_eq!(pg_restore(expected + 1), 0);
        assert_eq!(pg_course_replace(STAGING_BYTES + 1), 0);
        assert_eq!(pg_course_replace(0), 0);
        pg_step(1.0, -0.25, 0.0, 0);
        unsafe { std::ptr::copy_nonoverlapping(saved.as_ptr(), pg_transfer_ptr(), expected) };
        assert_eq!(pg_restore(expected), 1);
        assert_eq!(pg_save(), expected);
        assert_eq!(
            unsafe { std::slice::from_raw_parts(pg_transfer_ptr(), expected) },
            saved
        );
    }
}
