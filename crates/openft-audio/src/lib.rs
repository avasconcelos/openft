//! Live audio for openft: friendly device listing, capture with UTC
//! timestamps and conversion to 12 kHz mono, and timed transmit playback.

mod capture;
mod devices;
mod level;
mod pactl;
mod playback;
mod resample;

pub use capture::{AudioEvent, Capture};
pub use devices::{
    input_volume, is_virtual, list_inputs, list_outputs, set_input_volume, InputDevice,
};
pub use level::level_db;
pub use playback::Playback;
pub use resample::Resampler;

/// Errors from audio devices.
#[derive(Debug, thiserror::Error)]
pub enum AudioError {
    #[error("audio device '{0}' not found")]
    NotFound(String),
    #[error("audio system error: {0}")]
    Backend(String),
}
