//! Allocation-free planar skeletal poses. Angles are radians, distances use the
//! asset's local units, and every parent must precede its children.
use std::f32::consts::{PI, TAU};
pub mod spatial;
pub type Point = [f32; 2];
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform {
    pub translation: Point,
    pub angle: f32,
}
impl Transform {
    pub const IDENTITY: Self = Self::new(0., 0., 0.);
    pub const fn new(x: f32, y: f32, angle: f32) -> Self {
        Self {
            translation: [x, y],
            angle,
        }
    }
    fn valid(self) -> bool {
        self.angle.is_finite() && self.translation.iter().all(|v| v.is_finite())
    }
    pub fn point(self, [x, y]: Point) -> Point {
        let (s, c) = self.angle.sin_cos();
        [
            self.translation[0] + c * x - s * y,
            self.translation[1] + s * x + c * y,
        ]
    }
    fn inverse_point(self, [x, y]: Point) -> Point {
        let (s, c) = self.angle.sin_cos();
        let x = x - self.translation[0];
        let y = y - self.translation[1];
        [c * x + s * y, -s * x + c * y]
    }
    fn then_child(self, child: Self) -> Self {
        Self {
            translation: self.point(child.translation),
            angle: self.angle + child.angle,
        }
    }
    pub fn blend(self, to: Self, weight: f32) -> Self {
        let w = if weight.is_finite() {
            weight.clamp(0., 1.)
        } else {
            0.
        };
        if w == 0. {
            return self;
        }
        if w == 1. {
            return to;
        }
        let delta = (to.angle - self.angle + PI).rem_euclid(TAU) - PI;
        Self::new(
            self.translation[0] + (to.translation[0] - self.translation[0]) * w,
            self.translation[1] + (to.translation[1] - self.translation[1]) * w,
            self.angle + delta * w,
        )
    }
}
#[derive(Debug, Clone, Copy)]
pub struct Joint {
    pub parent: Option<usize>,
    pub bind: Transform,
}
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum AnimationError {
    InvalidHierarchy,
    InvalidTransform,
    InvalidDuration,
    InvalidKeyTimes,
}
pub struct Rig<const N: usize> {
    joints: [Joint; N],
    bind_world: [Transform; N],
}
impl<const N: usize> Rig<N> {
    pub fn new(joints: [Joint; N]) -> Result<Self, AnimationError> {
        let mut bind_world = [Transform::IDENTITY; N];
        for (i, joint) in joints.iter().enumerate() {
            if !joint.bind.valid() {
                return Err(AnimationError::InvalidTransform);
            }
            bind_world[i] = match joint.parent {
                Some(p) if p < i => bind_world[p].then_child(joint.bind),
                Some(_) => return Err(AnimationError::InvalidHierarchy),
                None => joint.bind,
            };
        }
        Ok(Self { joints, bind_world })
    }
    pub fn bind_pose(&self) -> [Transform; N] {
        self.joints.map(|j| j.bind)
    }
    pub fn world_pose(&self, local: &[Transform; N]) -> [Transform; N] {
        let mut result = [Transform::IDENTITY; N];
        for (i, joint) in self.joints.iter().enumerate() {
            result[i] = match joint.parent {
                Some(p) => result[p].then_child(local[i]),
                None => local[i],
            };
        }
        result
    }
    /// Rigid skin influence: transform a point from model-space bind pose to the current pose.
    pub fn skin_point(&self, posed: &[Transform; N], joint: usize, point: Point) -> Option<Point> {
        Some(
            posed
                .get(joint)?
                .point(self.bind_world.get(joint)?.inverse_point(point)),
        )
    }
}
#[derive(Debug, Copy, Clone)]
pub struct Key {
    pub time: f32,
    pub value: Transform,
}
impl Key {
    pub const fn new(time: f32, value: Transform) -> Self {
        Self { time, value }
    }
}
/// A missing joint channel uses its provided bind transform.
pub struct Clip<'a, const N: usize> {
    duration: f32,
    channels: [&'a [Key]; N],
}
impl<'a, const N: usize> Clip<'a, N> {
    pub fn new(duration: f32, channels: [&'a [Key]; N]) -> Result<Self, AnimationError> {
        if !duration.is_finite() || duration <= 0. {
            return Err(AnimationError::InvalidDuration);
        }
        for channel in &channels {
            let mut previous = -1.;
            for key in *channel {
                if !key.value.valid() {
                    return Err(AnimationError::InvalidTransform);
                }
                if !key.time.is_finite()
                    || key.time < 0.
                    || key.time <= previous
                    || key.time > duration
                {
                    return Err(AnimationError::InvalidKeyTimes);
                }
                previous = key.time;
            }
        }
        Ok(Self { duration, channels })
    }
    pub fn sample(&self, seconds: f32, looping: bool, bind: &[Transform; N]) -> [Transform; N] {
        let seconds = if seconds.is_finite() { seconds } else { 0. };
        let t = if looping {
            seconds.rem_euclid(self.duration)
        } else {
            seconds.clamp(0., self.duration)
        };
        std::array::from_fn(|i| {
            let keys = self.channels[i];
            if keys.is_empty() {
                return bind[i];
            }
            let right = keys.partition_point(|k| k.time <= t);
            if right == 0 {
                return keys[0].value;
            }
            if right == keys.len() {
                return keys[right - 1].value;
            }
            let a = keys[right - 1];
            let b = keys[right];
            a.value.blend(b.value, (t - a.time) / (b.time - a.time))
        })
    }
}
pub fn blend_poses<const N: usize>(
    first: &[Transform; N],
    second: &[Transform; N],
    weight: f32,
) -> [Transform; N] {
    std::array::from_fn(|i| first[i].blend(second[i], weight))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;
    fn point_eq(a: Point, b: Point) {
        assert!(
            (a[0] - b[0]).abs() < 1e-5 && (a[1] - b[1]).abs() < 1e-5,
            "{a:?} != {b:?}"
        )
    }
    fn rig() -> Rig<2> {
        Rig::new([
            Joint {
                parent: None,
                bind: Transform::new(1., 2., 0.),
            },
            Joint {
                parent: Some(0),
                bind: Transform::new(2., 0., 0.),
            },
        ])
        .unwrap()
    }
    #[test]
    fn bind_hierarchy_and_skin_point() {
        let rig = rig();
        let bind = rig.bind_pose();
        let world = rig.world_pose(&bind);
        point_eq(world[1].translation, [3., 2.]);
        point_eq(rig.skin_point(&world, 1, [4., 2.]).unwrap(), [4., 2.]);
        let mut pose = bind;
        pose[0].angle = FRAC_PI_2;
        pose[1].angle = FRAC_PI_2;
        let world = rig.world_pose(&pose);
        point_eq(world[1].translation, [1., 4.]);
        point_eq(rig.skin_point(&world, 1, [4., 2.]).unwrap(), [0., 4.]);
        assert_eq!(rig.skin_point(&world, 3, [0., 0.]), None);
    }
    #[test]
    fn midpoint_loop_and_blending_follow_shortest_rotation() {
        let bind = rig().bind_pose();
        let keys = [
            Key::new(0., Transform::new(0., 0., 170f32.to_radians())),
            Key::new(2., Transform::new(4., 0., (-170f32).to_radians())),
        ];
        let clip = Clip::new(2., [&keys[..], &[]]).unwrap();
        let sample = clip.sample(1., true, &bind);
        point_eq(sample[0].translation, [2., 0.]);
        assert!((sample[0].angle.abs() - PI).abs() < 1e-5);
        assert_eq!(sample[1], bind[1]);
        assert_eq!(clip.sample(3., true, &bind), sample);
        assert_eq!(clip.sample(-1., true, &bind), sample);
        assert_eq!(blend_poses(&bind, &sample, 0.), bind);
        assert_eq!(blend_poses(&bind, &sample, 1.), sample);
        point_eq(blend_poses(&bind, &sample, 0.5)[0].translation, [1.5, 1.]);
        assert_eq!(clip.sample(10., false, &bind)[0], keys[1].value);
    }
    #[test]
    fn malformed_hierarchy_and_keys_are_rejected() {
        assert!(matches!(
            Rig::new([Joint {
                parent: Some(0),
                bind: Transform::IDENTITY
            }]),
            Err(AnimationError::InvalidHierarchy)
        ));
        let bad = [Key::new(0., Transform::IDENTITY); 2];
        assert!(matches!(
            Clip::new(1., [&bad[..]]),
            Err(AnimationError::InvalidKeyTimes)
        ));
        assert!(matches!(
            Clip::<1>::new(f32::NAN, [&[]]),
            Err(AnimationError::InvalidDuration)
        ));
    }
}
