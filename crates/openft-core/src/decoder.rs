use crate::Mode;

/// Lowest sample rate any decoder accepts (FT8/FT4 audio goes up to 3 kHz).
pub const MIN_SAMPLE_RATE: u32 = 6_000;

/// One message decoded from a slot of audio.
#[derive(Debug, Clone, PartialEq)]
pub struct Decode {
    /// Signal-to-noise ratio in dB (2500 Hz reference bandwidth).
    pub snr_db: f32,
    /// Time offset from the start of the slot, in seconds.
    pub dt_s: f32,
    /// Audio frequency of the signal, in Hz.
    pub freq_hz: f32,
    /// Decoded message text, e.g. `CQ PY2XYZ GG66`.
    pub message: String,
}

/// Why a decoder could not process a slot.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum DecodeError {
    #[error("unsupported sample rate {0} Hz (minimum is 6000 Hz)")]
    UnsupportedSampleRate(u32),
    #[error("audio too short: {seconds:.2} s, need at least {needed:.2} s")]
    TooShort { seconds: f32, needed: f32 },
    #[error("decoder backend error: {0}")]
    Backend(String),
}

/// A pluggable FT8/FT4 decoder backend.
pub trait Decoder: Send {
    /// Short identifier of the backend, e.g. `ft8_lib`.
    fn name(&self) -> &str;

    /// Decode one slot of mono audio with samples in `[-1, 1]`.
    ///
    /// Takes `&mut self` because decoders keep state between slots
    /// (for example the table of recently heard callsigns).
    fn decode(
        &mut self,
        mode: Mode,
        samples: &[f32],
        sample_rate: u32,
    ) -> Result<Vec<Decode>, DecodeError>;
}

/// Checks that audio can be decoded at all. Every backend calls this first.
pub fn validate_input(mode: Mode, samples: &[f32], sample_rate: u32) -> Result<(), DecodeError> {
    if sample_rate < MIN_SAMPLE_RATE {
        return Err(DecodeError::UnsupportedSampleRate(sample_rate));
    }
    let seconds = samples.len() as f32 / sample_rate as f32;
    let needed = mode.min_signal_seconds();
    if seconds < needed {
        return Err(DecodeError::TooShort { seconds, needed });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_rejects_low_rate() {
        assert_eq!(
            validate_input(Mode::Ft8, &[0.0; 100_000], 5_000),
            Err(DecodeError::UnsupportedSampleRate(5_000))
        );
    }

    #[test]
    fn validate_rejects_short() {
        match validate_input(Mode::Ft8, &[0.0; 36_000], 12_000) {
            Err(DecodeError::TooShort { seconds, needed }) => {
                assert!((seconds - 3.0).abs() < 1e-4);
                assert!((needed - 12.64).abs() < 1e-4);
            }
            other => panic!("expected TooShort, got {other:?}"),
        }
    }

    #[test]
    fn validate_accepts_slot() {
        let samples = vec![0.0; (14.6 * 12_000.0) as usize];
        assert_eq!(validate_input(Mode::Ft8, &samples, 12_000), Ok(()));
    }
}
