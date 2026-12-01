//! Fixed-tick racing simulation shared by the native runner and WebAssembly host.
//!
//! The host supplies normalized controls once per tick. Coordinates and velocities
//! use meters and seconds. Display cadence, GPU resources and wall-clock time do
//! not enter the simulation.

mod save;
mod session;
pub use session::{Handling, Mission, MissionStatus, CUSTOM_PROFILE, MAX_TARGETS, SESSION_MAX};
mod track;
pub use save::{SaveError, SAVE_BYTES};
use track::separation;
pub use track::{
    track_bank, track_curve, track_height, wrap_distance, ROAD_HALF_WIDTH, TRACK_LENGTH,
};

pub const HZ: u32 = 60;
pub const DT: f32 = 1.0 / HZ as f32;
pub const LAPS: u32 = 3;
pub const OPPONENT_COUNT: usize = 4;
pub const IMPACT: u32 = 1;
pub const LAP: u32 = 2;
pub const FINISH: u32 = 4;
pub const BOOST: u32 = 8;
pub const RECHARGE: u32 = 16;
const VEHICLE_HALF_WIDTH: f32 = 0.84;
const BODY_LIMIT: f32 = ROAD_HALF_WIDTH - VEHICLE_HALF_WIDTH;
const FINISH_DISTANCE: f32 = TRACK_LENGTH * LAPS as f32;
const DRAW_DISTANCE: f32 = 520.0;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Opponent {
    pub id: u32,
    pub s: f32,
    pub distance: f32,
    pub lateral: f32,
    pub speed: f32,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Snapshot {
    pub s: f32,
    pub distance: f32,
    pub lateral: f32,
    pub speed: f32,
    pub lap: u32,
    pub time: f32,
    pub boost: f32,
    pub roll: f32,
    /// Suspension offset from nominal ride height in meters.
    pub y: f32,
    pub steer: f32,
    pub finished: bool,
    pub events: u32,
    pub place: u32,
    pub opponents: [Opponent; OPPONENT_COUNT],
    pub visible: u64,
    /// 0 running, 1 paused, 2 finished.
    pub phase: u32,
    pub last_lap: f32,
    pub best_lap: f32,
    pub lap_time: f32,
    pub yaw: f32,
    pub ticks: u32,
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Rival {
    distance: f32,
    lateral: f32,
    speed: f32,
    cruise: f32,
    phase: f32,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Game {
    pub course: engine_runtime::Course,
    handling: Handling,
    mission: Mission,
    seed: u32,
    ticks: u32,
    lap_start: u32,
    last_lap_ticks: u32,
    best_lap_ticks: u32,
    phase: u32,
    events: u32,
    distance: f32,
    speed: f32,
    lateral: f32,
    lateral_speed: f32,
    steer: f32,
    bank: f32,
    yaw: f32,
    heave: f32,
    heave_speed: f32,
    charge: f32,
    boosting: bool,
    boost_depleted: bool,
    contact_cooldown: u32,
    rivals: [Rival; OPPONENT_COUNT],
}

fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn finite_axis(value: f32, minimum: f32, maximum: f32) -> f32 {
    if value.is_finite() {
        value.clamp(minimum, maximum)
    } else {
        0.0
    }
}

/// Smooth periodic signal, with period 1 and range [-1,1]. Portably evaluates
/// opponent lane changes without a libm or a frame-driven source of randomness.
fn wave(turns: f32) -> f32 {
    let t = turns - (turns as u32) as f32;
    let half = if t < 0.5 { t * 2.0 } else { (1.0 - t) * 2.0 };
    2.0 * half * half * (3.0 - 2.0 * half) - 1.0
}

fn seed_unit(seed: u32, id: usize) -> f32 {
    let mut value = (seed ^ (id as u32 + 1).wrapping_mul(0x9e37_79b9)).wrapping_mul(0x85eb_ca6b);
    value ^= value >> 13;
    value = value.wrapping_mul(0xc2b2_ae35);
    (value >> 8) as f32 / 16_777_216.0
}

impl Game {
    pub fn new(seed: u32) -> Self {
        let rivals = core::array::from_fn(|i| {
            let phase = seed_unit(seed, i);
            Rival {
                distance: 9.0 + i as f32 * 8.5,
                lateral: [-3.6, 3.4, -1.2, 1.4][i],
                speed: 0.0,
                cruise: 64.0 + i as f32 * 2.9 + 2.0 * phase,
                phase,
            }
        });
        Self {
            course: engine_runtime::Course::meridian(),
            handling: Handling::preset(0).expect("balanced preset"),
            mission: Mission::default(),
            seed,
            ticks: 0,
            lap_start: 0,
            last_lap_ticks: 0,
            best_lap_ticks: 0,
            phase: 0,
            events: 0,
            distance: 0.0,
            speed: 0.0,
            lateral: 0.0,
            lateral_speed: 0.0,
            steer: 0.0,
            bank: 0.0,
            yaw: 0.0,
            heave: 0.0,
            heave_speed: 0.0,
            charge: 1.0,
            boosting: false,
            boost_depleted: false,
            contact_cooldown: 0,
            rivals,
        }
    }

    pub fn restart(&mut self) {
        let course = self.course.clone();
        *self = Self::new(self.seed);
        self.course = course;
    }

    pub fn set_paused(&mut self, paused: bool) {
        if self.phase != 2 {
            self.phase = u32::from(paused);
            self.events = 0;
        }
    }

    pub fn step(&mut self, throttle: f32, steer: f32, brake: f32, boost: bool) {
        if self.phase != 0 {
            return;
        }
        self.ticks += 1;
        self.events = 0;
        self.contact_cooldown = self.contact_cooldown.saturating_sub(1);
        let throttle = finite_axis(throttle, 0.0, 1.0);
        let steer = finite_axis(steer, -1.0, 1.0);
        let brake = finite_axis(brake, 0.0, 1.0);
        let curve = track_curve(self.distance);
        self.update_drive(throttle, brake, boost, curve);
        let lateral_before = self.lateral;
        self.update_handling(steer, curve);
        let old_distance = self.distance;
        let prev_lap = (old_distance / TRACK_LENGTH) as u32;
        self.distance = (self.distance + self.speed * DT).min(FINISH_DISTANCE);
        let recharge = self
            .course
            .crossed_pads(old_distance, self.distance, self.lateral);
        if recharge > 0.0 {
            self.charge = (self.charge + recharge).min(1.0);
            self.events |= RECHARGE;
        }
        self.step_mission(old_distance, self.distance, lateral_before);
        self.update_rivals();
        self.resolve_rivals();
        if (self.distance / TRACK_LENGTH) as u32 != prev_lap {
            self.last_lap_ticks = self.ticks - self.lap_start;
            self.lap_start = self.ticks;
            if self.best_lap_ticks == 0 || self.last_lap_ticks < self.best_lap_ticks {
                self.best_lap_ticks = self.last_lap_ticks;
            }
            self.events |= LAP;
        }
        if self.distance >= FINISH_DISTANCE {
            self.events |= FINISH;
            self.phase = 2;
            if self.mission.status == MissionStatus::Active {
                self.mission.status = MissionStatus::Expired;
            }
            self.boosting = false;
        }
    }

    fn update_drive(&mut self, throttle: f32, brake: f32, request: bool, curve: f32) {
        if !request && self.charge > 0.025 || self.charge >= 0.32 {
            self.boost_depleted = false;
        }
        let powered =
            request && throttle > 0.1 && brake < 0.1 && !self.boost_depleted && self.charge > 0.0;
        if powered && !self.boosting {
            self.events |= BOOST;
        }
        self.boosting = powered;
        if powered {
            self.charge = (self.charge - 0.17 * DT).max(0.0);
            if self.charge == 0.0 {
                self.boost_depleted = true;
            }
        } else {
            self.charge = (self.charge + 0.05 * DT).min(1.0);
        }
        let slope = (track_height(self.distance + 1.0) - track_height(self.distance - 1.0)) * 0.5;
        let boost_thrust = if powered {
            self.handling.boost_thrust
        } else {
            0.0
        };
        let drag = self.handling.drag * self.speed * self.speed + 1.15;
        let scrub = curve.abs() * self.speed * self.lateral_speed.abs() * 0.10;
        let acceleration = throttle * self.handling.thrust + boost_thrust
            - drag
            - scrub
            - brake * self.handling.brake
            - slope * 9.81;
        self.speed = (self.speed + acceleration * DT).clamp(0.0, 116.0);
    }

    fn update_handling(&mut self, input: f32, curve: f32) {
        self.steer = mix(self.steer, input, 0.15);
        let speed_ratio = (self.speed / 48.0).min(1.0);
        let target_lateral_speed = self.steer
            * self.handling.steering
            * (6.0 + 13.0 * speed_ratio)
            * (self.speed / 7.0).min(1.0);
        let outward = -curve * self.speed * self.speed * 0.27;
        self.lateral_speed += ((target_lateral_speed - self.lateral_speed) * 3.4 + outward) * DT;
        self.lateral += self.lateral_speed * DT;
        if self.lateral.abs() > BODY_LIMIT {
            let side = if self.lateral > 0.0 { 1.0 } else { -1.0 };
            self.lateral = BODY_LIMIT * side;
            let into_wall = self.lateral_speed * side;
            if into_wall > 0.0 {
                self.lateral_speed = -side * into_wall * 0.34;
                self.speed = (self.speed - into_wall * 0.27 - 0.15).max(0.0);
                self.contact(into_wall);
            }
        }
        let shoulder = (self.lateral.abs() - (BODY_LIMIT - 0.60)).clamp(0.0, 0.60);
        self.speed = (self.speed - shoulder * self.speed * 0.23 * DT).max(0.0);
        self.yaw = mix(
            self.yaw,
            (self.lateral_speed / (self.speed + 9.0)).clamp(-0.48, 0.48),
            0.12,
        );
        let target_bank = -self.steer * 0.35 * speed_ratio + track_bank(self.distance);
        self.bank = mix(self.bank, target_bank, 0.12);
        let seam = 0.035 * wave(self.distance / 19.0) * speed_ratio;
        let target_height = seam + shoulder * 0.16 + if self.boosting { 0.10 } else { 0.0 };
        self.heave_speed += ((target_height - self.heave) * 54.0 - self.heave_speed * 8.5) * DT;
        self.heave += self.heave_speed * DT;
    }

    fn contact(&mut self, intensity: f32) {
        if self.contact_cooldown == 0 && intensity > 0.9 && self.speed > 3.0 {
            self.events |= IMPACT;
            self.heave_speed += (intensity * 0.16).min(2.2);
            self.contact_cooldown = HZ / 3;
        }
    }

    fn update_rivals(&mut self) {
        for (i, r) in self.rivals.iter_mut().enumerate() {
            if r.distance >= FINISH_DISTANCE {
                continue;
            }
            let corner = track_curve(r.distance + 32.0).abs() * 1150.0;
            let target_speed = r.cruise - corner + 2.1 * wave(r.distance / 590.0 + r.phase);
            let acceleration = ((target_speed - r.speed) * 0.95).clamp(-17.0, 20.0);
            r.speed = (r.speed + acceleration * DT).max(0.0);
            r.distance = (r.distance + r.speed * DT).min(FINISH_DISTANCE);
            let lane = [-3.6, 3.4, -1.2, 1.4][i] + 1.05 * wave(r.distance / 420.0 + r.phase);
            r.lateral = mix(r.lateral, lane, 0.03);
        }
    }

    fn resolve_rivals(&mut self) {
        if self.contact_cooldown != 0 {
            return;
        }
        for i in 0..OPPONENT_COUNT {
            let r = self.rivals[i];
            if r.distance >= FINISH_DISTANCE {
                continue;
            }
            let delta = separation(self.distance, r.distance);
            let lateral_gap = self.lateral - r.lateral;
            if delta.abs() > 3.3 || lateral_gap.abs() >= VEHICLE_HALF_WIDTH * 2.0 {
                continue;
            }
            let side = if lateral_gap < 0.0 { -1.0 } else { 1.0 };
            let overlap = VEHICLE_HALF_WIDTH * 2.0 - lateral_gap.abs();
            self.lateral = (self.lateral + side * overlap).clamp(-BODY_LIMIT, BODY_LIMIT);
            self.lateral_speed += side * 2.8;
            let closing = if delta >= 0.0 {
                (self.speed - r.speed).max(0.0)
            } else {
                0.0
            };
            self.speed = (self.speed - 0.48 * closing).max(0.0);
            self.contact(2.8 + closing);
            break;
        }
    }

    /// Intersects the spatial candidate set with the set of live vehicles using
    /// the selected portable/native batched mask implementation.
    pub fn visible_opponents(&self, ahead_m: f32) -> u64 {
        let mut spatial = 0u64;
        let mut active = 0u64;
        let ahead = finite_axis(ahead_m, 0.0, TRACK_LENGTH * 0.5);
        for (i, rival) in self.rivals.iter().enumerate() {
            let delta = separation(self.distance, rival.distance);
            if (-4.5..=ahead).contains(&delta) {
                spatial |= 1 << i;
            }
            if rival.distance < FINISH_DISTANCE {
                active |= 1 << i;
            }
        }
        let mut output = [0u64];
        // All three buffers have length one by construction.
        engine_kernels::intersect(&[spatial], &[active], &mut output).expect("equal mask lengths");
        output[0]
    }

    pub fn snapshot(&self) -> Snapshot {
        let opponents = core::array::from_fn(|i| {
            let r = self.rivals[i];
            Opponent {
                id: i as u32,
                s: wrap_distance(r.distance),
                distance: r.distance,
                lateral: r.lateral,
                speed: r.speed,
            }
        });
        let place = 1 + self
            .rivals
            .iter()
            .filter(|r| {
                // A rival reaching the line on the same tick wins a photo-finish tie.
                r.distance > self.distance || r.distance == FINISH_DISTANCE
            })
            .count() as u32;
        Snapshot {
            s: wrap_distance(self.distance),
            distance: self.distance,
            lateral: self.lateral,
            speed: self.speed,
            lap: (1 + (self.distance / TRACK_LENGTH) as u32).min(LAPS),
            time: self.ticks as f32 * DT,
            boost: self.charge,
            roll: self.bank,
            y: self.heave,
            steer: self.steer,
            finished: self.phase == 2,
            events: self.events,
            place,
            opponents,
            visible: self.visible_opponents(DRAW_DISTANCE),
            phase: self.phase,
            last_lap: self.last_lap_ticks as f32 * DT,
            best_lap: self.best_lap_ticks as f32 * DT,
            lap_time: (if self.phase == 2 {
                self.last_lap_ticks
            } else {
                self.ticks - self.lap_start
            }) as f32
                * DT,
            yaw: self.yaw,
            ticks: self.ticks,
        }
    }
}

#[cfg(test)]
mod tests;
