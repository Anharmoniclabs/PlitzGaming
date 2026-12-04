//! Slipstream's Rust racing simulation, published in the workspace as `engine-core`.
//!
//! Start at [`slipstream::Game::step`] to follow one tick of driving, opponents
//! and race progression. Native players, the racing server and the WebAssembly
//! host use the same simulation.
//!
//! Existing users may continue importing these types from `engine_core`.
//!
//! ```
//! use engine_core::slipstream::Game;
//!
//! let mut race: engine_core::Game = Game::new(1);
//! race.step(1.0, 0.0, 0.0, false);
//! assert_eq!(race.snapshot().ticks, 1);
//! ```

pub mod slipstream;

pub use slipstream::{
    track_bank, track_curve, track_height, wrap_distance, Game, Handling, Mission, MissionStatus,
    Opponent, SaveError, Snapshot, BOOST, CUSTOM_PROFILE, DT, FINISH, HZ, IMPACT, LAP, LAPS,
    MAX_TARGETS, OPPONENT_COUNT, RECHARGE, ROAD_HALF_WIDTH, SAVE_BYTES, SESSION_MAX, TRACK_LENGTH,
};
