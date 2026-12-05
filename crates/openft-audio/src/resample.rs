use openft_core::SLOT_SAMPLE_RATE;

const TAPS: usize = 63;
const CUTOFF_HZ: f64 = 5000.0;

/// Converts interleaved multi-channel audio at any rate into 12 kHz mono.
///
/// Mixes channels, low-pass filters at 5 kHz (FT8/FT4 live below 3 kHz),
/// then interpolates linearly to 12 kHz. Keeps state between calls, so audio
/// can arrive in blocks of any size.
pub struct Resampler {
    from_rate: u32,
    channels: usize,
    taps: Vec<f32>,
    history: Vec<f32>,
    prev: Option<f32>,
    pos: f64,
    step: f64,
}

impl Resampler {
    pub fn new(from_rate: u32, channels: u16) -> Self {
        let passthrough = from_rate == SLOT_SAMPLE_RATE;
        let taps = if passthrough {
            vec![1.0]
        } else {
            lowpass(from_rate)
        };
        Self {
            from_rate,
            channels: usize::from(channels.max(1)),
            history: vec![0.0; taps.len() - 1],
            taps,
            prev: None,
            pos: 0.0,
            step: f64::from(from_rate) / f64::from(SLOT_SAMPLE_RATE),
        }
    }

    /// Delay the filter adds, in seconds (subtract from input timestamps).
    pub fn delay_s(&self) -> f64 {
        (self.taps.len() - 1) as f64 / 2.0 / f64::from(self.from_rate)
    }

    /// Feeds interleaved samples; returns the 12 kHz mono samples now ready.
    pub fn process(&mut self, interleaved: &[f32]) -> Vec<f32> {
        let ch = self.channels;
        let mono = interleaved
            .chunks_exact(ch)
            .map(|f| f.iter().sum::<f32>() / ch as f32);
        if self.taps.len() == 1 {
            return mono.collect();
        }

        // FIR low-pass over history + new input
        self.history.extend(mono);
        let n_out = self.history.len() + 1 - self.taps.len();
        let filtered: Vec<f32> = (0..n_out)
            .map(|i| {
                self.history[i..i + self.taps.len()]
                    .iter()
                    .zip(&self.taps)
                    .map(|(x, h)| x * h)
                    .sum()
            })
            .collect();
        self.history.drain(..n_out);

        // linear interpolation; index 0 is the last sample of the previous call
        let base: Vec<f32> = self.prev.into_iter().chain(filtered).collect();
        let mut out = Vec::new();
        while self.pos + 1.0 < base.len() as f64 {
            let i = self.pos as usize;
            let frac = (self.pos - i as f64) as f32;
            out.push(base[i] * (1.0 - frac) + base[i + 1] * frac);
            self.pos += self.step;
        }
        if let Some(&last) = base.last() {
            self.pos -= (base.len() - 1) as f64;
            self.prev = Some(last);
        }
        out
    }
}

/// Hann-windowed sinc low-pass, unity gain at DC.
fn lowpass(rate: u32) -> Vec<f32> {
    let fc = (CUTOFF_HZ.min(0.45 * f64::from(rate))) / f64::from(rate);
    let m = (TAPS - 1) as f64 / 2.0;
    let mut h: Vec<f64> = (0..TAPS)
        .map(|k| {
            let x = k as f64 - m;
            let sinc = if x == 0.0 {
                2.0 * fc
            } else {
                (2.0 * std::f64::consts::PI * fc * x).sin() / (std::f64::consts::PI * x)
            };
            let w = 0.5 - 0.5 * (2.0 * std::f64::consts::PI * k as f64 / (TAPS - 1) as f64).cos();
            sinc * w
        })
        .collect();
    let sum: f64 = h.iter().sum();
    h.iter_mut().for_each(|v| *v /= sum);
    h.into_iter().map(|v| v as f32).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Power of `hz` in `x` (Goertzel), normalised by length.
    fn goertzel(x: &[f32], hz: f32, rate: f32) -> f32 {
        let w = 2.0 * std::f32::consts::PI * hz / rate;
        let (mut s1, mut s2) = (0.0f32, 0.0f32);
        for &v in x {
            let s = v + 2.0 * w.cos() * s1 - s2;
            s2 = s1;
            s1 = s;
        }
        (s1 * s1 + s2 * s2 - 2.0 * w.cos() * s1 * s2) / (x.len() as f32).powi(2)
    }

    fn stereo_tone(hz: f32, rate: u32, secs: f32) -> Vec<f32> {
        let n = (rate as f32 * secs) as usize;
        (0..n)
            .flat_map(|i| {
                let v = 0.5 * (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin();
                [v, v]
            })
            .collect()
    }

    #[test]
    fn resample_48k_stereo_to_12k_mono() {
        let mut r = Resampler::new(48_000, 2);
        let input = stereo_tone(1000.0, 48_000, 1.0);
        // feed in uneven chunks, like a sound card would
        let mut out = Vec::new();
        for chunk in input.chunks(2 * 441) {
            out.extend(r.process(chunk));
        }
        assert!(
            (out.len() as i64 - 12_000).abs() <= 120,
            "{} samples",
            out.len()
        );
        let body = &out[200..out.len() - 200];
        let at = goertzel(body, 1000.0, 12_000.0);
        assert!(at > 100.0 * goertzel(body, 1500.0, 12_000.0));
        // amplitude preserved (0.5 sine → power 0.0625 → Goertzel ≈ 0.0625)
        assert!((at - 0.0625).abs() < 0.01, "power {at}");
    }

    #[test]
    fn resample_44k1_keeps_tone() {
        let mut r = Resampler::new(44_100, 2);
        let out = r.process(&stereo_tone(2500.0, 44_100, 1.0));
        assert!((out.len() as i64 - 12_000).abs() <= 120);
        let body = &out[200..out.len() - 200];
        assert!(goertzel(body, 2500.0, 12_000.0) > 100.0 * goertzel(body, 1200.0, 12_000.0));
    }

    #[test]
    fn rejects_alias_from_above_band() {
        // 9 kHz at 48 kHz would alias to 3 kHz at 12 kHz without filtering
        let mut r = Resampler::new(48_000, 2);
        let out = r.process(&stereo_tone(9000.0, 48_000, 1.0));
        let body = &out[200..out.len() - 200];
        assert!(goertzel(body, 3000.0, 12_000.0) < 0.0625 / 1000.0);
    }

    #[test]
    fn twelve_k_mono_passes_through() {
        let mut r = Resampler::new(12_000, 1);
        let input: Vec<f32> = (0..1000).map(|i| i as f32).collect();
        assert_eq!(r.process(&input), input);
        assert_eq!(r.delay_s(), 0.0);
    }
}
