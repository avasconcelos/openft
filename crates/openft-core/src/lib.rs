//! Core types and traits shared by every openft component.

mod decoder;
mod mode;
mod wav;

pub use decoder::{validate_input, Decode, DecodeError, Decoder, MIN_SAMPLE_RATE};
pub use mode::{Mode, ParseModeError};
pub use wav::{load_wav, WavError};
