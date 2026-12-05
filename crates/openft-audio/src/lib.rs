//! Live audio capture for openft: friendly input listing, capture with UTC
//! timestamps, and conversion to 12 kHz mono.

mod capture;
mod devices;
mod level;
mod resample;

pub use capture::{AudioEvent, Capture};
pub use devices::{is_virtual, list_inputs, InputDevice};
pub use level::level_db;
pub use resample::Resampler;

/// Errors from audio devices.
#[derive(Debug, thiserror::Error)]
pub enum AudioError {
    #[error("audio input '{0}' not found")]
    NotFound(String),
    #[error("audio system error: {0}")]
    Backend(String),
}
