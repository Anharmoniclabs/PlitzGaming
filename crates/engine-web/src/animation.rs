use engine_animation::{blend_poses, Clip, Joint, Key, Rig, Transform};
use std::{cell::RefCell, sync::OnceLock};

const UPPER: f32 = 0.42;
const LOWER: f32 = 0.40;
const PERIOD: f32 = 2.;
const SHOULDER: [Key; 5] = [
    Key::new(0., Transform::new(0., 0., 0.24)),
    Key::new(0.5, Transform::new(0., 0., 0.88)),
    Key::new(1., Transform::new(0., 0., 1.34)),
    Key::new(1.5, Transform::new(0., 0., 0.75)),
    Key::new(2., Transform::new(0., 0., 0.24)),
];
const ELBOW: [Key; 5] = [
    Key::new(0., Transform::new(UPPER, 0., 0.10)),
    Key::new(0.5, Transform::new(UPPER, 0., 0.90)),
    Key::new(1., Transform::new(UPPER, 0., 0.54)),
    Key::new(1.5, Transform::new(UPPER, 0., -0.16)),
    Key::new(2., Transform::new(UPPER, 0., 0.10)),
];
struct Fixture {
    rig: Rig<2>,
    clip: Clip<'static, 2>,
}
fn sample(seconds: f32, blend: f32) -> [f32; 6] {
    static FIXTURE: OnceLock<Fixture> = OnceLock::new();
    let fixture = FIXTURE.get_or_init(|| Fixture {
        rig: Rig::new([
            Joint {
                parent: None,
                bind: Transform::IDENTITY,
            },
            Joint {
                parent: Some(0),
                bind: Transform::new(UPPER, 0., 0.),
            },
        ])
        .unwrap(),
        clip: Clip::new(PERIOD, [&SHOULDER, &ELBOW]).unwrap(),
    });
    let bind = fixture.rig.bind_pose();
    let animated = fixture.clip.sample(seconds, true, &bind);
    let local = blend_poses(&bind, &animated, blend);
    let world = fixture.rig.world_pose(&local);
    let tip = fixture
        .rig
        .skin_point(&world, 1, [UPPER + LOWER, 0.])
        .unwrap();
    [
        world[0].translation[0],
        world[0].translation[1],
        world[1].translation[0],
        world[1].translation[1],
        tip[0],
        tip[1],
    ]
}
thread_local! {static FRAME:RefCell<[f32;6]>=const{RefCell::new([0.;6])};}
/// Returns the six XY coordinates of the gantry semaphore's shoulder, elbow and tip.
/// The caller copies the frame before invoking this function again on the same thread.
#[no_mangle]
pub extern "C" fn pg_rig_sample(seconds: f32, blend: f32) -> *const f32 {
    FRAME.with(|slot| {
        let mut frame = slot.borrow_mut();
        *frame = sample(seconds, blend);
        frame.as_ptr()
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn semaphore_sweeps_in_an_arc_and_keeps_both_link_lengths() {
        let bind = sample(1., 0.);
        assert_eq!(bind, [0., 0., UPPER, 0., UPPER + LOWER, 0.]);
        let a = sample(1., 1.);
        assert!(a[5] > 0.7);
        assert!((a[2].hypot(a[3]) - UPPER).abs() < 1e-5);
        assert!(((a[4] - a[2]).hypot(a[5] - a[3]) - LOWER).abs() < 1e-5);
        assert_eq!(a, sample(3., 1.));
    }
}
