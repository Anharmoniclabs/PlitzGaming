//! The lab's in-process world is separate from an active race in the same module.
use engine_physics::{BodyId, PhysicsWorld, Shape};
use std::cell::RefCell;

const BODY_WORDS: usize = 13;
const MAX_EXTRA: usize = 48;

struct Lab {
    world: PhysicsWorld,
    frame: Vec<f32>,
    extras: Vec<BodyId>,
    spawns: u32,
    bob: BodyId,
}
impl Lab {
    fn new() -> Self {
        let mut world = PhysicsWorld::new();
        let cuboid = |half| Shape::Box { half };
        world
            .add(cuboid([9.0, 0.30, 7.5]), [0.0, -0.30, 0.0], false)
            .unwrap();
        for level in 0..4 {
            let count = 4 - level;
            for col in 0..count {
                let x = (col as f32 - (count - 1) as f32 * 0.5) * 1.06 - 1.2;
                world
                    .add(
                        cuboid([0.52; 3]),
                        [x, 0.54 + level as f32 * 1.045, 0.0],
                        true,
                    )
                    .unwrap();
            }
        }
        world
            .add(cuboid([0.18, 2.65, 0.18]), [4.4, 2.65, -2.25], false)
            .unwrap();
        world
            .add(cuboid([0.92, 0.14, 0.18]), [3.65, 5.25, -2.25], false)
            .unwrap();
        let anchor = world
            .add(cuboid([0.15; 3]), [2.85, 5.06, -2.25], false)
            .unwrap();
        let bob = world
            .add(Shape::Sphere { radius: 0.61 }, [2.85, 2.48, -2.25], true)
            .unwrap();
        world.ball_joint(anchor, bob, [0.0; 3], [0.0, 2.58, 0.0]);
        world.impulse(bob, [-2.8, 0.0, 0.2], None);
        Self {
            world,
            frame: Vec::new(),
            extras: Vec::new(),
            spawns: 0,
            bob,
        }
    }

    fn spawn(&mut self, mode: u32) {
        // Bounded lifetime and body count even with repeated inputs on a phone.
        if self.extras.len() >= MAX_EXTRA {
            self.world.remove(self.extras.remove(0));
        }
        let index = self.spawns % 7;
        self.spawns = self.spawns.wrapping_add(1);
        let x = -1.2 + (index as f32 - 3.0) * 0.28;
        let (shape, p) = match mode {
            0 => (Shape::Box { half: [0.52; 3] }, [x, 6.0, 0.35]),
            1 => (Shape::Sphere { radius: 0.54 }, [x, 6.4, -0.1]),
            2 => (Shape::Sphere { radius: 0.58 }, [-1.35, 1.5, 5.9]),
            _ => return,
        };
        if let Some(id) = self.world.add(shape, p, true) {
            if mode == 2 {
                self.world.impulse(id, [0.25, 1.0, -13.0], None);
            }
            self.extras.push(id);
        }
    }

    fn frame(&mut self) -> *const f32 {
        self.frame.clear();
        for b in self.world.bodies() {
            let (shape, half) = match b.shape {
                Shape::Box { half } => (0.0, half),
                Shape::Sphere { radius } => (1.0, [radius; 3]),
            };
            self.frame
                .extend([b.id as f32, shape, u32::from(b.dynamic) as f32]);
            self.frame.extend(b.position);
            self.frame.extend(b.rotation);
            self.frame.extend(half);
        }
        self.frame.as_ptr()
    }
}

thread_local! { static LAB: RefCell<Lab> = RefCell::new(Lab::new()); }

#[no_mangle]
pub extern "C" fn pg_lab_reset() {
    LAB.with(|l| *l.borrow_mut() = Lab::new());
}
#[no_mangle]
pub extern "C" fn pg_lab_step() {
    LAB.with(|l| l.borrow_mut().world.step());
}
#[no_mangle]
pub extern "C" fn pg_lab_spawn(kind: u32) {
    LAB.with(|l| l.borrow_mut().spawn(kind));
}
#[no_mangle]
pub extern "C" fn pg_lab_ptr() -> *const f32 {
    LAB.with(|l| l.borrow_mut().frame())
}
#[no_mangle]
pub extern "C" fn pg_lab_count() -> usize {
    LAB.with(|l| l.borrow().frame.len() / BODY_WORDS)
}
#[no_mangle]
pub extern "C" fn pg_lab_contacts() -> usize {
    LAB.with(|l| l.borrow().world.contacts())
}
#[no_mangle]
pub extern "C" fn pg_lab_bob() -> BodyId {
    LAB.with(|l| l.borrow().bob)
}
#[no_mangle]
pub extern "C" fn pg_lab_gravity(y: f32) {
    LAB.with(|l| {
        l.borrow_mut()
            .world
            .set_gravity([0.0, y.clamp(-20.0, 0.0), 0.0]);
    });
}

#[no_mangle]
pub extern "C" fn pg_lab_push(ox: f32, oy: f32, oz: f32, dx: f32, dy: f32, dz: f32) -> BodyId {
    LAB.with(|l| {
        let mut lab = l.borrow_mut();
        let Some(hit) = lab.world.pick([ox, oy, oz], [dx, dy, dz], 100.0) else {
            return 0;
        };
        let n = (dx * dx + dy * dy + dz * dz).sqrt();
        lab.world.impulse(
            hit.body,
            [dx / n * 7.0, dy / n * 3.0 + 5.2, dz / n * 7.0],
            Some(hit.point),
        );
        hit.body
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lab_scene_builds_contacts_and_bounds_repeated_launches() {
        let mut lab = Lab::new();
        let initial = lab.world.bodies().count();
        assert_eq!(initial, 15);
        for _ in 0..180 {
            lab.world.step();
        }
        assert!(lab.world.contacts() > 0);
        for i in 0..MAX_EXTRA + 8 {
            lab.spawn((i % 3) as u32);
        }
        assert_eq!(lab.world.bodies().count(), initial + MAX_EXTRA);
        let frame = lab.frame();
        assert!(!frame.is_null());
        assert_eq!(lab.frame.len(), (initial + MAX_EXTRA) * BODY_WORDS);
    }
}
