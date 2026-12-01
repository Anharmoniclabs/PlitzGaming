//! Three-dimensional rigid-body service backed by Rapier. Handles, dimensions and
//! poses in this public interface are independent of the middleware's types.
use rapier3d::prelude::*;

pub type BodyId = u32;
pub const STEP: f32 = 1.0 / 60.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Box { half: [f32; 3] },
    Sphere { radius: f32 },
}

#[derive(Clone, Copy, Debug)]
pub struct Body {
    pub id: BodyId,
    pub shape: Shape,
    pub dynamic: bool,
    pub position: [f32; 3],
    /// Quaternion in xyzw order.
    pub rotation: [f32; 4],
}

#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub body: BodyId,
    pub point: [f32; 3],
    pub distance: f32,
}

struct Entry {
    id: BodyId,
    handle: RigidBodyHandle,
    shape: Shape,
    dynamic: bool,
}

pub struct PhysicsWorld {
    pipeline: PhysicsPipeline,
    islands: IslandManager,
    broad: DefaultBroadPhase,
    narrow: NarrowPhase,
    bodies: RigidBodySet,
    colliders: ColliderSet,
    joints: ImpulseJointSet,
    multibody: MultibodyJointSet,
    ccd: CCDSolver,
    query: QueryPipeline,
    params: IntegrationParameters,
    gravity: Vector<f32>,
    entries: Vec<Entry>,
    next_id: BodyId,
}

pub fn finite3(v: [f32; 3]) -> bool {
    v.iter().all(|x| x.is_finite())
}

impl PhysicsWorld {
    pub fn new() -> Self {
        Self {
            pipeline: PhysicsPipeline::new(),
            islands: IslandManager::new(),
            broad: DefaultBroadPhase::new(),
            narrow: NarrowPhase::new(),
            bodies: RigidBodySet::new(),
            colliders: ColliderSet::new(),
            joints: ImpulseJointSet::new(),
            multibody: MultibodyJointSet::new(),
            ccd: CCDSolver::new(),
            query: QueryPipeline::new(),
            params: IntegrationParameters {
                dt: STEP,
                ..Default::default()
            },
            gravity: Vector::new(0.0, -9.81, 0.0),
            entries: Vec::new(),
            next_id: 1,
        }
    }

    pub fn add(&mut self, shape: Shape, position: [f32; 3], dynamic: bool) -> Option<BodyId> {
        if !finite3(position) {
            return None;
        }
        let collider = match shape {
            Shape::Box { half: [x, y, z] }
                if [x, y, z].iter().all(|a| a.is_finite() && *a > 0.0) =>
            {
                ColliderBuilder::cuboid(x, y, z)
            }
            Shape::Sphere { radius } if radius.is_finite() && radius > 0.0 => {
                ColliderBuilder::ball(radius)
            }
            _ => return None,
        };
        let id = self.next_id;
        self.next_id = self.next_id.checked_add(1)?;
        let builder = if dynamic {
            RigidBodyBuilder::dynamic()
        } else {
            RigidBodyBuilder::fixed()
        };
        let handle = self.bodies.insert(
            builder
                .translation(position.into())
                .ccd_enabled(dynamic)
                .angular_damping(0.12)
                .linear_damping(0.015)
                .user_data(id as u128)
                .build(),
        );
        self.colliders.insert_with_parent(
            collider
                .density(1.0)
                .friction(0.72)
                .restitution(0.20)
                .build(),
            handle,
            &mut self.bodies,
        );
        self.entries.push(Entry {
            id,
            handle,
            shape,
            dynamic,
        });
        self.query.update(&self.colliders);
        Some(id)
    }

    fn handle(&self, id: BodyId) -> Option<RigidBodyHandle> {
        self.entries.iter().find(|e| e.id == id).map(|e| e.handle)
    }

    pub fn remove(&mut self, id: BodyId) -> bool {
        let Some(index) = self.entries.iter().position(|e| e.id == id) else {
            return false;
        };
        let entry = self.entries.swap_remove(index);
        self.bodies.remove(
            entry.handle,
            &mut self.islands,
            &mut self.colliders,
            &mut self.joints,
            &mut self.multibody,
            true,
        );
        self.query.update(&self.colliders);
        true
    }

    pub fn set_gravity(&mut self, gravity: [f32; 3]) -> bool {
        if !finite3(gravity) {
            return false;
        }
        self.gravity = gravity.into();
        for (_, body) in self.bodies.iter_mut() {
            if body.is_dynamic() {
                body.wake_up(true);
            }
        }
        true
    }

    pub fn impulse(&mut self, id: BodyId, impulse: [f32; 3], at: Option<[f32; 3]>) -> bool {
        if !finite3(impulse) || at.is_some_and(|p| !finite3(p)) {
            return false;
        }
        let Some(body) = self.handle(id).and_then(|h| self.bodies.get_mut(h)) else {
            return false;
        };
        if !body.is_dynamic() {
            return false;
        }
        if let Some(point) = at {
            body.apply_impulse_at_point(impulse.into(), point.into(), true);
        } else {
            body.apply_impulse(impulse.into(), true);
        }
        true
    }

    pub fn ball_joint(
        &mut self,
        a: BodyId,
        b: BodyId,
        anchor_a: [f32; 3],
        anchor_b: [f32; 3],
    ) -> bool {
        if a == b || !finite3(anchor_a) || !finite3(anchor_b) {
            return false;
        }
        let (Some(ha), Some(hb)) = (self.handle(a), self.handle(b)) else {
            return false;
        };
        let joint = SphericalJointBuilder::new()
            .local_anchor1(anchor_a.into())
            .local_anchor2(anchor_b.into());
        self.joints.insert(ha, hb, joint, true);
        true
    }

    pub fn step(&mut self) {
        self.pipeline.step(
            &self.gravity,
            &self.params,
            &mut self.islands,
            &mut self.broad,
            &mut self.narrow,
            &mut self.bodies,
            &mut self.colliders,
            &mut self.joints,
            &mut self.multibody,
            &mut self.ccd,
            Some(&mut self.query),
            &(),
            &(),
        );
    }

    pub fn bodies(&self) -> impl Iterator<Item = Body> + '_ {
        self.entries.iter().map(|e| {
            let b = &self.bodies[e.handle];
            let q = b.rotation().quaternion();
            Body {
                id: e.id,
                shape: e.shape,
                dynamic: e.dynamic,
                position: (*b.translation()).into(),
                rotation: [q.i, q.j, q.k, q.w],
            }
        })
    }

    pub fn contacts(&self) -> usize {
        self.narrow
            .contact_pairs()
            .filter(|p| p.has_any_active_contact)
            .count()
    }

    pub fn pick(&self, origin: [f32; 3], direction: [f32; 3], max_distance: f32) -> Option<Hit> {
        if !finite3(origin)
            || !finite3(direction)
            || !max_distance.is_finite()
            || max_distance <= 0.0
        {
            return None;
        }
        let dir: Vector<f32> = direction.into();
        let ray = Ray::new(origin.into(), dir.try_normalize(1e-6)?);
        let (collider, distance) = self.query.cast_ray(
            &self.bodies,
            &self.colliders,
            &ray,
            max_distance,
            true,
            QueryFilter::only_dynamic(),
        )?;
        let handle = self.colliders[collider].parent()?;
        Some(Hit {
            body: self.bodies[handle].user_data as BodyId,
            point: ray.point_at(distance).into(),
            distance,
        })
    }
}

impl Default for PhysicsWorld {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const CUBE: Shape = Shape::Box { half: [0.5; 3] };

    #[test]
    fn indexed_stack_settles_on_floor_without_interpenetrating() {
        let mut world = PhysicsWorld::new();
        world
            .add(
                Shape::Box {
                    half: [8.0, 0.5, 8.0],
                },
                [0.0, -0.5, 0.0],
                false,
            )
            .unwrap();
        let first = world.add(CUBE, [0.0, 1.0, 0.0], true).unwrap();
        let second = world.add(CUBE, [0.0, 2.5, 0.0], true).unwrap();
        for _ in 0..600 {
            world.step();
        }
        let y = |id| world.bodies().find(|b| b.id == id).unwrap().position[1];
        assert!((y(first) - 0.5).abs() < 0.04 && (y(second) - 1.5).abs() < 0.06);
        assert!(world.contacts() >= 2);
    }

    #[test]
    fn raycast_applies_an_off_center_impulse_and_removal_invalidates_id() {
        let mut world = PhysicsWorld::new();
        let id = world.add(CUBE, [0.0, 2.0, 0.0], true).unwrap();
        let hit = world.pick([0.4, 2.4, 4.0], [0.0, 0.0, -1.0], 8.0).unwrap();
        assert_eq!(hit.body, id);
        assert!((hit.distance - 3.5).abs() < 1e-4);
        assert!(world.impulse(id, [0.0, 0.5, -4.0], Some(hit.point)));
        world.step();
        let state = world.bodies().next().unwrap();
        assert!(state.rotation[0].abs() > 1e-4 && state.position[2] < 0.0);
        assert!(world.remove(id));
        assert!(!world.impulse(id, [0.0; 3], None));
        assert!(world.pick([0.4, 2.4, 4.0], [0.0, 0.0, -1.0], 8.0).is_none());
    }

    #[test]
    fn joint_maintains_anchor_separation_while_swinging() {
        let mut world = PhysicsWorld::new();
        let anchor = world.add(CUBE, [0.0, 4.0, 0.0], false).unwrap();
        let bob = world
            .add(Shape::Sphere { radius: 0.4 }, [0.0, 2.0, 0.0], true)
            .unwrap();
        assert!(world.ball_joint(anchor, bob, [0.0; 3], [0.0, 2.0, 0.0]));
        world.impulse(bob, [1.0, 0.0, 0.0], None);
        for _ in 0..180 {
            world.step();
            let p = world.bodies().find(|b| b.id == bob).unwrap().position;
            let d = ((p[1] - 4.0).powi(2) + p[0] * p[0] + p[2] * p[2]).sqrt();
            assert!((d - 2.0).abs() < 0.03);
        }
    }
}
