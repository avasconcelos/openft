//! Signal-to-noise ratio on the WSJT-X scale: signal power over the noise
//! power in a 2500 Hz bandwidth. This is the number sent in reports.

use realfft::RealFftPlanner;

use crate::Mode;

/// Bandwidth the noise is measured in, as WSJT-X does.
const NOISE_BW_HZ: f32 = 2500.0;
/// Where transmissions start in the slot, in seconds (DT 0).
const TX_START_S: f32 = 0.5;
/// Lowest and highest reported values.
const SNR_RANGE: (f32, f32) = (-30.0, 40.0);

/// Tone spacing (Hz), tone count and signal length (s) of each mode.
fn shape(mode: Mode) -> (f32, usize, f32) {
    match mode {
        Mode::Ft8 => (6.25, 8, 12.64),
        Mode::Ft4 => (20.833, 4, 4.48),
    }
}

/// SNR in dB of the signal whose lowest tone is at `freq_hz` and that starts
/// `dt_s` seconds after the usual 0.5 s, in a slot of `samples` at `rate`.
pub fn snr_db(mode: Mode, samples: &[f32], rate: u32, freq_hz: f32, dt_s: f32) -> f32 {
    let (spacing, tones, length) = shape(mode);
    let n = (rate as usize / 3).next_power_of_two(); // ~2.9 Hz bins at 12 kHz
    let bin = rate as f32 / n as f32;
    let start = (((TX_START_S + dt_s) * rate as f32).max(0.0)) as usize;
    let end = (((TX_START_S + dt_s + length) * rate as f32) as usize).min(samples.len());

    let fft = RealFftPlanner::<f32>::new().plan_fft_forward(n);
    let window: Vec<f32> = (0..n)
        .map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / n as f32).cos())
        .collect();
    let mut power = vec![0.0f64; n / 2 + 1];
    let mut frames = 0;
    let mut input = fft.make_input_vec();
    let mut output = fft.make_output_vec();
    let mut pos = start;
    while pos + n <= end {
        for (i, x) in input.iter_mut().enumerate() {
            *x = samples[pos + i] * window[i];
        }
        if fft.process(&mut input, &mut output).is_err() {
            break;
        }
        for (p, c) in power.iter_mut().zip(&output) {
            *p += f64::from(c.norm_sqr());
        }
        frames += 1;
        pos += n / 2;
    }
    if frames == 0 {
        return SNR_RANGE.0;
    }

    let at = |hz: f32| ((hz / bin).round() as usize).min(power.len() - 1);
    let mut band: Vec<f64> = power[at(200.0)..at(3000.0)].to_vec();
    band.sort_by(f64::total_cmp);
    let noise = band[band.len() / 2].max(f64::MIN_POSITIVE);
    let (lo, hi) = (at(freq_hz - spacing), at(freq_hz + spacing * tones as f32));
    let signal: f64 = power[lo..=hi].iter().map(|p| p - noise).sum();
    let noise_bw = noise * f64::from(NOISE_BW_HZ / bin);
    let snr = 10.0 * (signal.max(noise_bw * 1e-4) / noise_bw).log10();
    (snr as f32).clamp(SNR_RANGE.0, SNR_RANGE.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// White Gaussian noise with unit variance (Box-Muller over a small LCG).
    fn noise(n: usize, mut seed: u64) -> Vec<f32> {
        let mut uniform = move || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((seed >> 11) as f64 + 0.5) / (1u64 << 53) as f64
        };
        (0..n)
            .map(|_| {
                ((-2.0 * uniform().ln()).sqrt() * (2.0 * std::f64::consts::PI * uniform()).cos())
                    as f32
            })
            .collect()
    }

    /// A slot holding `tone` (amplitude 1) scaled to `snr` dB in 2500 Hz.
    fn slot_with(tone: &[f32], snr: f32) -> Vec<f32> {
        let rate = 12_000.0;
        // signal power 0.5·a², noise power in 2500 Hz = 2500 / (rate/2)
        let a = (10f32.powf(snr / 10.0) * (NOISE_BW_HZ / (rate / 2.0)) / 0.5).sqrt();
        let mut out = noise(180_000, 7);
        for (i, s) in tone.iter().enumerate() {
            out[6000 + i] += a * s;
        }
        out
    }

    /// A plain sine standing in for an FT8 signal at `freq` for 12.64 s.
    fn sine(freq: f32) -> Vec<f32> {
        (0..151_680)
            .map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / 12_000.0).sin())
            .collect()
    }

    #[test]
    fn matches_known_snr() {
        for want in [-20.0, -10.0, 0.0, 10.0] {
            let got = snr_db(
                Mode::Ft8,
                &slot_with(&sine(1520.0), want),
                12_000,
                1500.0,
                0.0,
            );
            assert!((got - want).abs() < 1.5, "want {want}, got {got}");
        }
    }

    #[test]
    fn silence_is_floor() {
        let got = snr_db(Mode::Ft8, &noise(180_000, 3), 12_000, 1500.0, 0.0);
        assert!(got < -20.0, "{got}");
    }
}
