//! General 3D glTF-compatible poses. Matrices are column-major; quaternions XYZW.
pub type Matrix = [f32; 16];
pub const IDENTITY: Matrix = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];
pub const MAX_NODES: usize = 2048;
pub const MAX_KEYS: usize = 262_144;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trs {
    pub translation: [f32; 3],
    pub rotation: [f32; 4],
    pub scale: [f32; 3],
}
impl Default for Trs {
    fn default() -> Self {
        Self {
            translation: [0.; 3],
            rotation: [0., 0., 0., 1.],
            scale: [1.; 3],
        }
    }
}
fn normalized(mut q: [f32; 4]) -> Option<[f32; 4]> {
    let length = q.iter().map(|x| x * x).sum::<f32>().sqrt();
    if !length.is_finite() || length < 1e-12 {
        return None;
    }
    for x in &mut q {
        *x /= length;
    }
    Some(q)
}
fn slerp(a: [f32; 4], mut b: [f32; 4], weight: f32) -> [f32; 4] {
    let mut dot = a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
    if dot < 0. {
        for x in &mut b {
            *x = -*x;
        }
        dot = -dot;
    }
    let (left, right) = if dot > 0.9995 {
        (1. - weight, weight)
    } else {
        let theta = dot.clamp(-1., 1.).acos();
        (
            ((1. - weight) * theta).sin() / theta.sin(),
            (weight * theta).sin() / theta.sin(),
        )
    };
    normalized(std::array::from_fn(|i| a[i] * left + b[i] * right)).unwrap_or(a)
}
impl Trs {
    pub fn valid(self) -> bool {
        self.translation
            .iter()
            .chain(self.scale.iter())
            .all(|x| x.is_finite())
            && self.rotation.iter().all(|x| x.is_finite())
            && (self.rotation.iter().map(|x| x * x).sum::<f32>() - 1.).abs() < 0.001
    }
    pub fn matrix(self) -> Matrix {
        let [x, y, z, w] = self.rotation;
        let [sx, sy, sz] = self.scale;
        [
            (1. - 2. * (y * y + z * z)) * sx,
            2. * (x * y + z * w) * sx,
            2. * (x * z - y * w) * sx,
            0.,
            2. * (x * y - z * w) * sy,
            (1. - 2. * (x * x + z * z)) * sy,
            2. * (y * z + x * w) * sy,
            0.,
            2. * (x * z + y * w) * sz,
            2. * (y * z - x * w) * sz,
            (1. - 2. * (x * x + y * y)) * sz,
            0.,
            self.translation[0],
            self.translation[1],
            self.translation[2],
            1.,
        ]
    }
    fn blend(self, other: Self, weight: f32) -> Self {
        Self {
            translation: std::array::from_fn(|i| {
                self.translation[i] + (other.translation[i] - self.translation[i]) * weight
            }),
            scale: std::array::from_fn(|i| {
                self.scale[i] + (other.scale[i] - self.scale[i]) * weight
            }),
            rotation: slerp(self.rotation, other.rotation, weight),
        }
    }
}
pub fn multiply(a: &Matrix, b: &Matrix) -> Matrix {
    std::array::from_fn(|i| (0..4).map(|k| a[i % 4 + k * 4] * b[i / 4 * 4 + k]).sum())
}
#[derive(Clone, Copy, Debug)]
pub enum LocalTransform {
    Trs(Trs),
    Matrix(Matrix),
}
impl LocalTransform {
    fn matrix(self) -> Matrix {
        match self {
            Self::Trs(t) => t.matrix(),
            Self::Matrix(m) => m,
        }
    }
    fn valid(self) -> bool {
        match self {
            Self::Trs(t) => t.valid(),
            Self::Matrix(m) => {
                m.iter().all(|v| v.is_finite())
                    && m[3] == 0.
                    && m[7] == 0.
                    && m[11] == 0.
                    && m[15] == 1.
            }
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub parent: Option<usize>,
    pub local: LocalTransform,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Hierarchy,
    Transform,
    Channel,
    KeyTimes,
    Capacity,
}
pub struct Rig {
    nodes: Vec<Node>,
    order: Vec<usize>,
}
impl Rig {
    pub fn new(nodes: Vec<Node>) -> Result<Self, Error> {
        if nodes.is_empty() || nodes.len() > MAX_NODES {
            return Err(Error::Capacity);
        }
        let mut children = vec![Vec::new(); nodes.len()];
        let mut order = Vec::with_capacity(nodes.len());
        for (i, node) in nodes.iter().enumerate() {
            if !node.local.valid() {
                return Err(Error::Transform);
            }
            if let Some(p) = node.parent {
                if p >= nodes.len() || p == i {
                    return Err(Error::Hierarchy);
                }
                children[p].push(i);
            } else {
                order.push(i);
            }
        }
        let mut next = 0;
        while next < order.len() {
            let i = order[next];
            order.extend(&children[i]);
            next += 1;
        }
        if order.len() != nodes.len() {
            return Err(Error::Hierarchy);
        }
        Ok(Self { nodes, order })
    }
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }
    /// Returns node world transforms, preserving the caller's node order.
    pub fn sample(
        &self,
        clip: Option<&Clip>,
        seconds: f32,
        blend: f32,
        looping: bool,
    ) -> Vec<Matrix> {
        let mut local: Vec<_> = self.nodes.iter().map(|n| n.local).collect();
        let blend = if blend.is_finite() {
            blend.clamp(0., 1.)
        } else {
            0.
        };
        if let Some(clip) = clip {
            let time = if seconds.is_finite() { seconds } else { 0. };
            let time = if looping && clip.duration > 0. {
                time.rem_euclid(clip.duration)
            } else {
                time.clamp(0., clip.duration)
            };
            for channel in &clip.channels {
                if let LocalTransform::Trs(ref mut t) = local[channel.node] {
                    let value = channel.sample(time);
                    match channel.path {
                        Path::Translation => t.translation.copy_from_slice(&value[..3]),
                        Path::Scale => t.scale.copy_from_slice(&value[..3]),
                        Path::Rotation => t.rotation = value,
                    }
                }
            }
            for (node, pose) in self.nodes.iter().zip(local.iter_mut()) {
                if let (LocalTransform::Trs(bind), LocalTransform::Trs(animated)) =
                    (node.local, *pose)
                {
                    *pose = LocalTransform::Trs(bind.blend(animated, blend));
                }
            }
        }
        let mut world = vec![IDENTITY; local.len()];
        for &i in &self.order {
            world[i] = match self.nodes[i].parent {
                Some(p) => multiply(&world[p], &local[i].matrix()),
                None => local[i].matrix(),
            };
        }
        world
    }
    /// glTF joint palette in world space. A mesh host can apply inverse mesh-world afterwards.
    pub fn skin_palette(
        &self,
        world: &[Matrix],
        joints: &[usize],
        inverse_bind: &[Matrix],
    ) -> Result<Vec<Matrix>, Error> {
        if world.len() != self.nodes.len()
            || joints.len() != inverse_bind.len()
            || joints.iter().any(|&j| j >= world.len())
            || inverse_bind.iter().flatten().any(|v| !v.is_finite())
        {
            return Err(Error::Transform);
        }
        Ok(joints
            .iter()
            .zip(inverse_bind)
            .map(|(&j, bind)| multiply(&world[j], bind))
            .collect())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Path {
    Translation,
    Rotation,
    Scale,
}
impl Path {
    pub fn width(self) -> usize {
        if self == Self::Rotation {
            4
        } else {
            3
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Interpolation {
    Linear,
    Step,
    CubicSpline,
}
pub struct Channel {
    pub node: usize,
    pub path: Path,
    pub interpolation: Interpolation,
    pub times: Vec<f32>,
    pub values: Vec<f32>,
}
impl Channel {
    fn sample(&self, time: f32) -> [f32; 4] {
        let width = self.path.width();
        let cubic = self.interpolation == Interpolation::CubicSpline;
        let stride = width * if cubic { 3 } else { 1 };
        let offset = if cubic { width } else { 0 };
        let key = |i: usize| {
            std::array::from_fn(|j| {
                if j < width {
                    self.values[i * stride + offset + j]
                } else {
                    0.
                }
            })
        };
        let right = self.times.partition_point(|&t| t <= time);
        if right == 0 {
            return key(0);
        }
        if right == self.times.len() || self.interpolation == Interpolation::Step {
            return key(right - 1);
        }
        let left = right - 1;
        let dt = self.times[right] - self.times[left];
        let t = (time - self.times[left]) / dt;
        let a = key(left);
        let b = key(right);
        if self.path == Path::Rotation && !cubic {
            return slerp(a, b, t);
        }
        let value = std::array::from_fn(|j| {
            if j >= width {
                return 0.;
            }
            if !cubic {
                return a[j] + (b[j] - a[j]) * t;
            }
            let t2 = t * t;
            let t3 = t2 * t;
            (2. * t3 - 3. * t2 + 1.) * a[j]
                + (t3 - 2. * t2 + t) * dt * self.values[left * stride + 2 * width + j]
                + (-2. * t3 + 3. * t2) * b[j]
                + (t3 - t2) * dt * self.values[right * stride + j]
        });
        if self.path == Path::Rotation {
            normalized(value).unwrap_or(a)
        } else {
            value
        }
    }
}
pub struct Clip {
    pub duration: f32,
    channels: Vec<Channel>,
}
impl Clip {
    pub fn new(rig: &Rig, channels: Vec<Channel>) -> Result<Self, Error> {
        if channels.len() > rig.node_count() * 3 {
            return Err(Error::Capacity);
        }
        let mut seen = vec![[false; 3]; rig.node_count()];
        let mut duration = 0.0f32;
        let mut keys = 0;
        for c in &channels {
            if c.node >= rig.node_count()
                || !matches!(rig.nodes[c.node].local, LocalTransform::Trs(_))
            {
                return Err(Error::Channel);
            }
            let path = match c.path {
                Path::Translation => 0,
                Path::Rotation => 1,
                Path::Scale => 2,
            };
            if seen[c.node][path] {
                return Err(Error::Channel);
            }
            seen[c.node][path] = true;
            keys += c.times.len();
            if keys > MAX_KEYS {
                return Err(Error::Capacity);
            }
            if c.times.is_empty()
                || c.times.iter().any(|t| !t.is_finite() || *t < 0.)
                || c.times.windows(2).any(|w| w[0] >= w[1])
            {
                return Err(Error::KeyTimes);
            }
            let cubic = c.interpolation == Interpolation::CubicSpline;
            let stride = c.path.width() * if cubic { 3 } else { 1 };
            if c.values.len() != c.times.len() * stride || c.values.iter().any(|v| !v.is_finite()) {
                return Err(Error::Channel);
            }
            if c.path == Path::Rotation
                && c.values.chunks_exact(stride).any(|v| {
                    let off = if cubic { 4 } else { 0 };
                    (v[off..off + 4].iter().map(|x| x * x).sum::<f32>() - 1.).abs() > 0.001
                })
            {
                return Err(Error::Transform);
            }
            duration = duration.max(*c.times.last().unwrap());
        }
        Ok(Self { duration, channels })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn near(a: f32, b: f32) {
        assert!((a - b).abs() < 1e-5, "{a} != {b}");
    }
    fn node(parent: Option<usize>, x: f32) -> Node {
        Node {
            parent,
            local: LocalTransform::Trs(Trs {
                translation: [x, 0., 0.],
                ..Trs::default()
            }),
        }
    }
    #[test]
    fn unordered_hierarchy_and_inverse_bind() {
        let rig = Rig::new(vec![node(Some(2), 2.), node(Some(0), 3.), node(None, 1.)]).unwrap();
        let world = rig.sample(None, 0., 1., false);
        near(world[1][12], 6.);
        let mut inverse = IDENTITY;
        inverse[12] = -6.;
        let palette = rig.skin_palette(&world, &[1], &[inverse]).unwrap();
        near(palette[0][12], 0.);
        assert!(Rig::new(vec![node(Some(1), 0.), node(Some(0), 0.)]).is_err());
    }
    #[test]
    fn quaternion_rotation_blend_and_loop() {
        let rig = Rig::new(vec![node(None, 0.), node(Some(0), 1.)]).unwrap();
        let clip = Clip::new(
            &rig,
            vec![Channel {
                node: 0,
                path: Path::Rotation,
                interpolation: Interpolation::Linear,
                times: vec![0., 2.],
                values: vec![0., 0., 0., 1., 0., 0., 1., 0.],
            }],
        )
        .unwrap();
        let world = rig.sample(Some(&clip), 1., 1., false);
        near(world[1][12], 0.);
        near(world[1][13], 1.);
        let bind = rig.sample(Some(&clip), 1., 0., false);
        near(bind[1][12], 1.);
        near(bind[1][13], 0.);
        assert_eq!(world, rig.sample(Some(&clip), 3., 1., true));
    }
    #[test]
    fn step_cubic_and_rejected_channels() {
        let rig = Rig::new(vec![node(None, 0.)]).unwrap();
        let step = Clip::new(
            &rig,
            vec![Channel {
                node: 0,
                path: Path::Translation,
                interpolation: Interpolation::Step,
                times: vec![0., 1.],
                values: vec![0., 0., 0., 4., 0., 0.],
            }],
        )
        .unwrap();
        near(rig.sample(Some(&step), 0.9, 1., false)[0][12], 0.);
        near(rig.sample(Some(&step), 1., 1., false)[0][12], 4.);
        let cubic = Clip::new(
            &rig,
            vec![Channel {
                node: 0,
                path: Path::Translation,
                interpolation: Interpolation::CubicSpline,
                times: vec![0., 1.],
                values: vec![
                    0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 4., 0., 0., 0., 0., 0.,
                ],
            }],
        )
        .unwrap();
        near(rig.sample(Some(&cubic), 0.5, 1., false)[0][12], 2.);
        assert!(Clip::new(
            &rig,
            vec![Channel {
                node: 0,
                path: Path::Scale,
                interpolation: Interpolation::Linear,
                times: vec![1., 1.],
                values: vec![1.; 6]
            }]
        )
        .is_err());
    }
}
