//! Power spectrum lines for the waterfall.

use std::sync::Arc;

use realfft::{RealFftPlanner, RealToComplex};

use crate::SLOT_SAMPLE_RATE;

/// Highest audio frequency shown on the waterfall, in Hz.
pub const SPECTRUM_MAX_HZ: f32 = 3000.0;

/// Width of one FFT bin, in Hz, for 12 kHz audio.
pub fn bin_hz(fft_size: usize) -> f32 {
    SLOT_SAMPLE_RATE as f32 / fft_size as f32
}

/// Turns blocks of 12 kHz mono audio into power spectra (dB) from 0 to 3000 Hz.
pub struct Spectrum {
    fft: Arc<dyn RealToComplex<f32>>,
    window: Vec<f32>,
}

impl Spectrum {
    pub fn new(fft_size: usize) -> Self {
        let fft = RealFftPlanner::<f32>::new().plan_fft_forward(fft_size);
        let window = (0..fft_size)
            .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / fft_size as f32).cos())
            .collect();
        Self { fft, window }
    }

    /// Power in dB per bin, from 0 Hz up to [`SPECTRUM_MAX_HZ`]. Uses the last
    /// `fft_size` samples (zero-padded when shorter), Hann-windowed.
    pub fn line(&mut self, samples: &[f32]) -> Vec<f32> {
        let n = self.window.len();
        let tail = &samples[samples.len().saturating_sub(n)..];
        let mut input = self.fft.make_input_vec();
        for (i, (&s, &w)) in tail.iter().zip(&self.window).enumerate() {
            input[i] = s * w;
        }
        let mut output = self.fft.make_output_vec();
        self.fft
            .process(&mut input, &mut output)
            .expect("buffers come from the same plan");
        let bins = (SPECTRUM_MAX_HZ / bin_hz(n)) as usize + 1;
        output[..bins]
            .iter()
            .map(|c| 10.0 * (c.norm_sqr() + 1e-12).log10())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, n: usize) -> Vec<f32> {
        (0..n)
            .map(|i| (2.0 * std::f32::consts::PI * hz * i as f32 / 12_000.0).sin() * 0.5)
            .collect()
    }

    #[test]
    fn tone_peaks_at_its_bin() {
        let mut s = Spectrum::new(4096);
        let line = s.line(&tone(1500.0, 4096));
        let peak = line
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .unwrap()
            .0;
        assert!(
            (peak as f32 * bin_hz(4096) - 1500.0).abs() < 3.0,
            "peak at bin {peak}"
        );
        assert_eq!(line.len(), (SPECTRUM_MAX_HZ / bin_hz(4096)) as usize + 1);
    }

    #[test]
    fn tone_stands_out_of_silence() {
        let mut s = Spectrum::new(4096);
        let line = s.line(&tone(800.0, 4096));
        let peak = line.iter().cloned().fold(f32::MIN, f32::max);
        let far = line[(2500.0 / bin_hz(4096)) as usize];
        assert!(peak - far > 60.0, "peak {peak} dB vs {far} dB");
    }

    #[test]
    fn short_input_is_zero_padded() {
        let mut s = Spectrum::new(4096);
        assert_eq!(s.line(&[0.0; 10]).len(), s.line(&tone(1000.0, 8192)).len());
    }
}
