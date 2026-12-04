//! Browser bridge for the bounded event-script VM. Keys are UTF-8 ASCII, with
//! a fixed record shared only for the duration of the synchronous descriptor read.
use crate::{HOST, STAGING_BYTES};
use engine_script::{Program, MAX_KEY_BYTES, MAX_SOURCE_BYTES};
use std::cell::RefCell;

#[repr(C)]
struct EventRecord {
    key_len: u32,
    duration_ms: u32,
    priority: u32,
    key: [u8; MAX_KEY_BYTES],
}

struct ScriptHost {
    program: Program,
    record: EventRecord,
}

thread_local! {
    static SCRIPT: RefCell<ScriptHost> = RefCell::new(ScriptHost {
        program: Program::meridian(),
        record: EventRecord { key_len: 0, duration_ms: 0, priority: 0, key: [0; MAX_KEY_BYTES] },
    });
}

#[no_mangle]
pub extern "C" fn pg_describe_event(events: u32) -> *const u8 {
    SCRIPT.with(|slot| {
        let mut host = slot.borrow_mut();
        let ScriptHost { program, record } = &mut *host;
        let Some(cue) = program.describe(events) else {
            return std::ptr::null();
        };
        let key = cue.key.as_bytes();
        record.key[..key.len()].copy_from_slice(key);
        record.key_len = key.len() as u32;
        record.duration_ms = u32::from(cue.duration_ms);
        record.priority = u32::from(cue.priority);
        std::ptr::from_ref(record).cast()
    })
}

#[no_mangle]
pub extern "C" fn pg_script_replace(len: usize) -> u32 {
    if len > MAX_SOURCE_BYTES || len > STAGING_BYTES {
        return 0;
    }
    HOST.with(|slot| {
        let host = slot.borrow();
        let Ok(source) = std::str::from_utf8(&host.transfer[..len]) else {
            return 0;
        };
        SCRIPT.with(|script| u32::from(script.borrow_mut().program.reload(source).is_ok()))
    })
}
