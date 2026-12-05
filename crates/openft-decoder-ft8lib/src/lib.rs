//! openft decoder backend built on [ft8_lib](https://github.com/kgoba/ft8_lib).
//!
//! SNR values are ft8_lib's rough estimate (sync score × 0.5), not the
//! calibrated SNR WSJT-X reports. `dt_s` follows the WSJT-X convention:
//! offset from the nominal transmission start, 0.5 s into the slot.

mod ffi;

use std::os::raw::c_int;
use std::sync::Mutex;

use openft_core::{validate_input, Decode, DecodeError, Decoder, Mode};

/// ft8_lib keeps its callsign table in C globals, so every call is serialized.
static FT8LIB_LOCK: Mutex<()> = Mutex::new(());

const MAX_DECODES: usize = 50;

/// Transmissions nominally start 0.5 s into the slot (WSJT-X DT reference).
const NOMINAL_START_S: f32 = 0.5;

/// FT8/FT4 decoder backed by ft8_lib.
///
/// All instances share one callsign table (an ft8_lib limitation).
#[derive(Debug, Default)]
pub struct Ft8LibDecoder;

impl Ft8LibDecoder {
    pub fn new() -> Self {
        Self
    }
}

impl Decoder for Ft8LibDecoder {
    fn name(&self) -> &str {
        "ft8_lib"
    }

    fn decode(
        &mut self,
        mode: Mode,
        samples: &[f32],
        sample_rate: u32,
    ) -> Result<Vec<Decode>, DecodeError> {
        validate_input(mode, samples, sample_rate)?;
        let num_samples = c_int::try_from(samples.len())
            .map_err(|_| DecodeError::Backend("audio buffer too large".into()))?;
        let sample_rate_c = c_int::try_from(sample_rate)
            .map_err(|_| DecodeError::UnsupportedSampleRate(sample_rate))?;

        let mut out = [ffi::OpenftDecode::default(); MAX_DECODES];
        let n = {
            let _guard = FT8LIB_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            // SAFETY: `samples` holds `num_samples` floats and `out` holds
            // MAX_DECODES entries; the C side writes at most `max_out` of them.
            unsafe {
                ffi::openft_ft8lib_decode(
                    c_int::from(mode == Mode::Ft4),
                    samples.as_ptr(),
                    num_samples,
                    sample_rate_c,
                    out.as_mut_ptr(),
                    MAX_DECODES as c_int,
                )
            }
        };
        if n < 0 {
            return Err(DecodeError::Backend(format!("ft8_lib returned {n}")));
        }
        Ok(out[..n as usize].iter().map(to_decode).collect())
    }
}

fn to_decode(d: &ffi::OpenftDecode) -> Decode {
    let bytes: Vec<u8> = d
        .text
        .iter()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    Decode {
        snr_db: d.snr,
        dt_s: d.time_sec - NOMINAL_START_S,
        freq_hz: d.freq_hz,
        message: String::from_utf8_lossy(&bytes).trim().to_string(),
    }
}
