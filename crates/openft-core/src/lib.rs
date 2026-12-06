//! Core types and traits shared by every openft component.

mod cty;
mod decoder;
mod mode;
mod slot;
mod snr;
mod spectrum;
pub mod usb;
mod wav;

pub use cty::{country_of, Country};
pub use decoder::{validate_input, Decode, DecodeError, Decoder, MIN_SAMPLE_RATE};
pub use mode::{Mode, ParseModeError};
pub use slot::{
    decode_at_seconds, slot_of, SlotCollector, SlotId, UtcInstant, MAX_LATE_START_S,
    SLOT_SAMPLE_RATE,
};
pub use snr::snr_db;
pub use spectrum::{bin_hz, Spectrum, SPECTRUM_MAX_HZ};
pub use wav::{load_wav, WavError};
