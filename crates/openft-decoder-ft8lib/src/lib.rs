//! openft decoder backend built on [ft8_lib](https://github.com/kgoba/ft8_lib).
//!
//! SNR values are ft8_lib's rough estimate (sync score × 0.5), not the
//! calibrated SNR WSJT-X reports. `dt_s` follows the WSJT-X convention:
//! offset from the nominal transmission start, 0.5 s into the slot.

mod ffi;

use std::ffi::CString;
use std::os::raw::c_int;
use std::sync::Mutex;

use openft_core::{validate_input, Decode, DecodeError, Decoder, Mode, MIN_SAMPLE_RATE};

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
        // ft8_lib's own SNR is a rough score; report on the WSJT-X scale instead
        Ok(out[..n as usize]
            .iter()
            .map(to_decode)
            .map(|mut d| {
                d.snr_db = openft_core::snr_db(mode, samples, sample_rate, d.freq_hz, d.dt_s);
                d
            })
            .collect())
    }
}

/// Lowest and highest audio frequency (Hz) a transmission may start at.
pub const ENCODE_FREQ_RANGE: std::ops::RangeInclusive<f32> = 200.0..=3000.0;

/// Encodes `message` as FT8/FT4 audio with its lowest tone at `freq_hz`.
///
/// Returns only the transmission itself (12.64 s for FT8, 5.04 s for FT4),
/// with no silence around it. Mono, samples in `[-1, 1]`.
pub fn encode(
    mode: Mode,
    message: &str,
    freq_hz: f32,
    sample_rate: u32,
) -> Result<Vec<f32>, DecodeError> {
    if sample_rate < MIN_SAMPLE_RATE {
        return Err(DecodeError::UnsupportedSampleRate(sample_rate));
    }
    if !ENCODE_FREQ_RANGE.contains(&freq_hz) {
        return Err(DecodeError::Backend(format!(
            "frequency {freq_hz} Hz outside {}..={} Hz",
            ENCODE_FREQ_RANGE.start(),
            ENCODE_FREQ_RANGE.end()
        )));
    }
    let text = CString::new(message.trim().to_ascii_uppercase())
        .map_err(|_| DecodeError::Backend("message contains a NUL byte".into()))?;
    let sample_rate_c = c_int::try_from(sample_rate)
        .map_err(|_| DecodeError::UnsupportedSampleRate(sample_rate))?;

    // One extra second of headroom over the exact transmission length.
    let capacity = ((mode.min_signal_seconds() + 1.0) * sample_rate as f32) as usize;
    let mut out = vec![0.0f32; capacity];
    let n = {
        let _guard = FT8LIB_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        // SAFETY: `text` is NUL-terminated and `out` holds `capacity` floats,
        // which the C side never exceeds.
        unsafe {
            ffi::openft_ft8lib_encode(
                c_int::from(mode == Mode::Ft4),
                text.as_ptr(),
                freq_hz,
                sample_rate_c,
                out.as_mut_ptr(),
                capacity as c_int,
            )
        }
    };
    match n {
        n if n >= 0 => {
            out.truncate(n as usize);
            Ok(out)
        }
        -2 => Err(DecodeError::Backend(format!(
            "cannot encode message '{message}'"
        ))),
        n => Err(DecodeError::Backend(format!("ft8_lib encode returned {n}"))),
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
