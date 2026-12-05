//! Places a transmission inside a full slot of audio.

use openft_core::Mode;

/// Transmissions start 0.5 s into the slot.
pub const TX_START_S: f32 = 0.5;

/// A full slot of silence with `signal` starting at [`TX_START_S`].
/// The signal is cut if it would run past the end of the slot.
pub fn slot_audio(mode: Mode, signal: &[f32], sample_rate: u32) -> Vec<f32> {
    let len = (mode.slot_seconds() * sample_rate as f32) as usize;
    let start = ((TX_START_S * sample_rate as f32) as usize).min(len);
    let take = signal.len().min(len - start);
    let mut audio = vec![0.0; len];
    audio[start..start + take].copy_from_slice(&signal[..take]);
    audio
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signal_starts_half_a_second_in() {
        let audio = slot_audio(Mode::Ft8, &[1.0; 10], 12_000);
        assert_eq!(audio.len(), 180_000);
        assert_eq!(audio[5_999], 0.0);
        assert_eq!(audio[6_000], 1.0);
        assert_eq!(audio[6_009], 1.0);
        assert_eq!(audio[6_010], 0.0);
    }

    #[test]
    fn long_signal_is_cut_at_slot_end() {
        let audio = slot_audio(Mode::Ft4, &[1.0; 200_000], 12_000);
        assert_eq!(audio.len(), 90_000);
        assert_eq!(audio[89_999], 1.0);
    }
}
