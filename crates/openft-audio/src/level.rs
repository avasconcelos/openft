/// Input level in dB on the WSJT-X scale: `10·log10(mean(x²))` with `x` in
/// 16-bit integer units. Silence is 0 dB; 30–60 dB is the good range.
pub fn level_db(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let mean_sq =
        samples.iter().map(|&s| (s * 32768.0).powi(2)).sum::<f32>() / samples.len() as f32;
    (10.0 * mean_sq.max(1.0).log10()).max(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_db_matches_wsjtx_scale() {
        let sine: Vec<f32> = (0..12_000)
            .map(|i| 0.1 * (i as f32 * std::f32::consts::FRAC_PI_6).sin())
            .collect();
        let expected = 10.0 * (3276.8f32 * 3276.8 / 2.0).log10(); // ≈ 67.3
        assert!(
            (level_db(&sine) - expected).abs() < 0.2,
            "{}",
            level_db(&sine)
        );
        assert_eq!(level_db(&[0.0; 100]), 0.0);
        assert_eq!(level_db(&[]), 0.0);
    }
}
