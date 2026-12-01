//! Track coordinates are meters along a periodic ribbon and meters to its right.
pub const TRACK_LENGTH: f32 = 3600.0;
pub const ROAD_HALF_WIDTH: f32 = 8.0;

const SEGMENT_LENGTH: f32 = 150.0;
// Each half-circuit turns exactly 180 degrees. Offsets sum to zero, so
// integrating the opposite-facing second half closes the ribbon in world space.
const CURVE_OFFSET_PER_KM: [f32; 12] = [
    -1.6, -1.6, 2.2, 3.4, 1.2, -1.6, -3.4, -2.0, 0.4, 1.8, 2.0, -0.8,
];
const HEIGHT_M: [f32; 24] = [
    8.0, 8.0, 10.0, 15.0, 22.0, 27.0, 25.0, 19.0, 12.0, 8.0, 8.0, 10.0, 15.0, 19.0, 17.0, 12.0,
    9.0, 7.0, 8.0, 13.0, 16.0, 14.0, 10.0, 8.0,
];

/// Distance along the circuit in [0, TRACK_LENGTH).
pub fn wrap_distance(distance: f32) -> f32 {
    if !distance.is_finite() {
        return 0.0;
    }
    let s = distance % TRACK_LENGTH;
    if s < 0.0 {
        s + TRACK_LENGTH
    } else {
        s
    }
}

fn interpolate(distance: f32, values: &[f32]) -> f32 {
    let position = wrap_distance(distance) / SEGMENT_LENGTH;
    let station = position as usize;
    let index = station % values.len();
    let t = position - station as f32;
    let blend = t * t * (3.0 - 2.0 * t);
    let next = (index + 1) % values.len();
    values[index] + (values[next] - values[index]) * blend
}

/// Signed horizontal curvature in inverse meters. A positive value turns right.
pub fn track_curve(distance: f32) -> f32 {
    core::f32::consts::TAU / TRACK_LENGTH + interpolate(distance, &CURVE_OFFSET_PER_KM) * 0.001
}

/// Elevation above the circuit datum, in meters.
pub fn track_height(distance: f32) -> f32 {
    interpolate(distance, &HEIGHT_M)
}

/// Signed road bank in radians.
pub fn track_bank(distance: f32) -> f32 {
    track_curve(distance) * 20.0
}

/// Signed shortest arc from `from` to `to`. Handles passes across the lap seam.
pub(crate) fn separation(from: f32, to: f32) -> f32 {
    wrap_distance(to - from + TRACK_LENGTH * 0.5) - TRACK_LENGTH * 0.5
}
