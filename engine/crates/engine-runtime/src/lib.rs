//! Shared asset compiler and runtime data for the Plitz engine.
mod mission;
pub use mission::{Mission, MissionStatus, MAX_TARGETS};
mod format;
pub use format::{Course, Pad, MAX_PADS};

impl Course {
    pub fn meridian() -> Self {
        Self::decode(include_bytes!(concat!(env!("OUT_DIR"), "/meridian.pack")))
            .expect("default course validated by build script")
    }

    /// Returns the charge of pads whose entry lines the racer crossed this step.
    /// Distances are absolute. An entry on a lap seam triggers once in (old, new].
    pub fn crossed_pads(&self, old_distance: f32, new_distance: f32, lateral: f32) -> f32 {
        if !old_distance.is_finite()
            || !new_distance.is_finite()
            || !lateral.is_finite()
            || new_distance <= old_distance
            || self.length <= 0.0
        {
            return 0.0;
        }
        self.pads
            .iter()
            .filter(|p| (p.lateral - lateral).abs() <= p.half_width)
            .map(|p| {
                let before = ((old_distance - p.s) / self.length).floor();
                let after = ((new_distance - p.s) / self.length).floor();
                (after - before) * p.charge
            })
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic_pack_and_damage_rejection() {
        let c = Course::meridian();
        let bytes = c.encode().unwrap();
        assert_eq!(Course::decode(&bytes).unwrap(), c);
        assert_eq!(
            Course::from_source(include_str!("../../../../games/slipstream/assets/course/meridian.course"))
                .unwrap()
                .encode()
                .unwrap(),
            bytes
        );
        for end in 0..bytes.len() {
            assert!(Course::decode(&bytes[..end]).is_err());
        }
        let mut damaged = bytes;
        damaged[20] ^= 1;
        assert!(Course::decode(&damaged).is_err());
    }
    #[test]
    fn exact_crossing_and_wrap() {
        let c = Course {
            length: 3600.,
            pads: vec![Pad {
                id: 1,
                s: 0.,
                lateral: -2.,
                half_width: 1.,
                charge: 0.25,
            }],
        };
        assert_eq!(c.crossed_pads(3599., 3600., -1.), 0.25);
        assert_eq!(c.crossed_pads(3600., 3601., -1.), 0.);
        assert_eq!(c.crossed_pads(3599., 3601., 1.), 0.);
    }
    #[test]
    fn invalid_sources_are_rejected() {
        for text in [
            "length=3600\n1,50,7,3,0.5",
            "length=3600\n1,NaN,0,3,0.4",
            "length=3600\n1,10,0,1,0.1\n1,20,0,1,0.2",
            "length=3600\n1,3599.999,0,1,0.2",
        ] {
            assert!(Course::from_source(text).is_err());
        }
    }
}
