//! A headless survey tool using only the engine objective API. A scan reports
//! arbitrary beacon IDs on a fixed tick. No course, vehicle or renderer is loaded.
use engine_runtime::{Mission, MissionStatus};

fn main() {
    let mut survey =
        Mission::from_source(include_str!("survey.mission")).expect("survey definition");
    // Visits include a scan in the wrong order and two scans of the same beacon.
    for hits in [&[902][..], &[401], &[401], &[], &[902], &[705]] {
        survey.advance(hits);
        println!(
            "tick {}: {}/{} surveyed",
            survey.elapsed,
            survey.progress,
            survey.targets.len()
        );
    }
    assert_eq!(survey.status, MissionStatus::Complete);
    assert_eq!(survey.elapsed, 6);
}
