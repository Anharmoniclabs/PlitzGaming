//! Bounded tick-driven mission rules shared by games and headless tools.
pub const MAX_TARGETS: usize = 16;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[repr(u32)]
pub enum MissionStatus {
    #[default]
    Idle = 0,
    Active = 1,
    Complete = 2,
    Expired = 3,
}
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Mission {
    pub status: MissionStatus,
    pub targets: Vec<u32>,
    pub progress: usize,
    pub elapsed: u32,
    pub deadline: u32,
}
impl Mission {
    pub fn new(targets: &[u32], deadline: u32) -> Option<Self> {
        if targets.is_empty() || targets.len() > MAX_TARGETS || !(1..=216000).contains(&deadline) {
            return None;
        }
        for (i, id) in targets.iter().enumerate() {
            if targets[..i].contains(id) {
                return None;
            }
        }
        Some(Self {
            status: MissionStatus::Active,
            targets: targets.to_vec(),
            progress: 0,
            elapsed: 0,
            deadline,
        })
    }
    pub fn from_source(source: &str) -> Result<Self, &'static str> {
        if source.len() > 2048 {
            return Err("mission exceeds 2048 bytes");
        }
        let mut lines = source
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with('#'));
        if lines.next() != Some("PLITZ-MISSION 1") {
            return Err("unsupported mission header");
        }
        let mut deadline = None;
        let mut ids = None;
        for line in lines {
            let (key, value) = line.split_once('=').ok_or("missing equals")?;
            match key.trim() {
                "limit_ticks" if deadline.is_none() => {
                    deadline = Some(value.trim().parse().map_err(|_| "bad time limit")?)
                }
                "targets" if ids.is_none() => {
                    let mut v = Vec::new();
                    for id in value.split(',') {
                        if v.len() >= MAX_TARGETS {
                            return Err("too many targets");
                        }
                        v.push(id.trim().parse::<u32>().map_err(|_| "bad target ID")?);
                    }
                    ids = Some(v);
                }
                _ => return Err("unknown or duplicate property"),
            }
        }
        Self::new(
            &ids.ok_or("missing targets")?,
            deadline.ok_or("missing time limit")?,
        )
        .ok_or("duplicate targets or invalid bounds")
    }
    /// Call once for each fixed tick with the distinct triggers entered in motion order.
    /// A hit on the deadline tick counts. Completion or timeout freezes elapsed time.
    pub fn advance(&mut self, hits: &[u32]) {
        if self.status != MissionStatus::Active {
            return;
        }
        self.elapsed += 1;
        for hit in hits {
            if self.targets.get(self.progress) == Some(hit) {
                self.progress += 1;
                if self.progress == self.targets.len() {
                    self.status = MissionStatus::Complete;
                    return;
                }
            }
        }
        if self.elapsed >= self.deadline {
            self.status = MissionStatus::Expired;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn advances_in_trigger_order_and_finishes_on_deadline() {
        let mut m = Mission::from_source("PLITZ-MISSION 1\nlimit_ticks=3\ntargets=7,3,9").unwrap();
        m.advance(&[9, 3]);
        assert_eq!(m.progress, 0);
        m.advance(&[7, 7]);
        assert_eq!(m.progress, 1);
        m.advance(&[9, 3, 9]);
        assert_eq!(m.status, MissionStatus::Complete);
        m.advance(&[]);
        assert_eq!(m.elapsed, 3);
    }
    #[test]
    fn rejects_invalid_specs_and_freezes_at_expiry() {
        for s in [
            "PLITZ-MISSION 1\nlimit_ticks=0\ntargets=1",
            "PLITZ-MISSION 1\nlimit_ticks=60\ntargets=1,1",
            "PLITZ-MISSION 0\nlimit_ticks=60\ntargets=1",
            "PLITZ-MISSION 1\nlimit_ticks=60\nlimit_ticks=5\ntargets=1",
        ] {
            assert!(Mission::from_source(s).is_err());
        }
        let mut m = Mission::new(&[1], 1).unwrap();
        m.advance(&[]);
        m.advance(&[1]);
        assert_eq!(
            (m.status, m.progress, m.elapsed),
            (MissionStatus::Expired, 0, 1)
        );
    }
}
