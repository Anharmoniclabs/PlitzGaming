use super::{HOST, STAGING_BYTES};
use engine_core::{Handling, Mission, MissionStatus, CUSTOM_PROFILE, MAX_TARGETS};

#[no_mangle]
pub extern "C" fn pg_profile_set(id: u32) -> u32 {
    HOST.with(|h| Handling::preset(id).map_or(0, |p| u32::from(h.borrow_mut().game.set_profile(p))))
}
#[no_mangle]
pub extern "C" fn pg_profile_custom(
    thrust: f32,
    boost: f32,
    brake: f32,
    steering: f32,
    drag: f32,
) -> u32 {
    HOST.with(|h| {
        Handling::new(CUSTOM_PROFILE, [thrust, boost, brake, steering, drag])
            .map_or(0, |p| u32::from(h.borrow_mut().game.set_profile(p)))
    })
}
#[no_mangle]
pub extern "C" fn pg_profile_value(field: u32) -> f32 {
    HOST.with(|h| {
        let p = h.borrow().game.profile();
        if field == 0 {
            p.id as f32
        } else {
            p.values().get(field as usize - 1).copied().unwrap_or(0.0)
        }
    })
}
#[no_mangle]
pub extern "C" fn pg_mission_start(count: usize, deadline: u32) -> u32 {
    if count == 0 || count > MAX_TARGETS {
        return 0;
    }
    HOST.with(|h| {
        let mut h = h.borrow_mut();
        let ids: Vec<_> = h.transfer[..count * 4]
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        u32::from(h.game.start_mission(&ids, deadline))
    })
}
#[no_mangle]
pub extern "C" fn pg_mission_source(len: usize) -> u32 {
    if len > STAGING_BYTES {
        return 0;
    }
    HOST.with(|h| {
        let mut h = h.borrow_mut();
        let source = if len == 0 {
            include_str!("../../../../games/slipstream/assets/missions/midnight-relay.mission")
        } else {
            let Ok(s) = std::str::from_utf8(&h.transfer[..len]) else {
                return 0;
            };
            s
        };
        let Ok(m) = Mission::from_source(source) else {
            return 0;
        };
        u32::from(h.game.start_mission(&m.targets, m.deadline))
    })
}
#[no_mangle]
pub extern "C" fn pg_mission_clear() {
    HOST.with(|h| h.borrow_mut().game.clear_mission())
}
#[no_mangle]
pub extern "C" fn pg_mission_value(field: u32, index: usize) -> u32 {
    HOST.with(|h| {
        let h = h.borrow();
        let m = h.game.mission();
        match field {
            0 => m.status as u32,
            1 => m.progress as u32,
            2 => m.targets.len() as u32,
            3 => m.deadline,
            4 => m.elapsed,
            5 => m.targets.get(index).copied().unwrap_or(0),
            _ => MissionStatus::Idle as u32,
        }
    })
}
#[no_mangle]
pub extern "C" fn pg_session_save() -> usize {
    HOST.with(|h| {
        let mut h = h.borrow_mut();
        let b = h.game.save_session();
        h.transfer[..b.len()].copy_from_slice(&b);
        b.len()
    })
}
#[no_mangle]
pub extern "C" fn pg_session_restore(len: usize) -> u32 {
    if len > STAGING_BYTES {
        return 0;
    }
    HOST.with(|h| {
        let mut h = h.borrow_mut();
        let super::Host { game, transfer, .. } = &mut *h;
        u32::from(game.restore_session(&transfer[..len]).is_ok())
    })
}
