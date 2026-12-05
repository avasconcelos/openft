use std::path::PathBuf;

use openft_core::{load_wav, DecodeError, Decoder, Mode};
use openft_decoder_ft8lib::Ft8LibDecoder;

fn corpus(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../vendor/ft8_lib/test/wav")
        .join(name)
}

fn has_cq(decodes: &[openft_core::Decode]) -> bool {
    decodes
        .iter()
        .any(|d| d.message == "CQ IK4LZH JN54" && (d.freq_hz - 708.0).abs() < 5.0)
}

#[test]
fn decodes_strong_cq() {
    let (samples, rate) = load_wav(&corpus("20m_busy/test_01.wav")).unwrap();
    let decodes = Ft8LibDecoder::new()
        .decode(Mode::Ft8, &samples, rate)
        .unwrap();
    assert!(has_cq(&decodes), "missing CQ IK4LZH JN54 in {decodes:#?}");
    assert!(decodes.len() >= 10, "only {} decodes", decodes.len());
}

#[test]
fn silence_decodes_nothing() {
    let samples = vec![0.0f32; 15 * 12_000];
    let decodes = Ft8LibDecoder::new()
        .decode(Mode::Ft8, &samples, 12_000)
        .unwrap();
    assert!(decodes.is_empty());
}

#[test]
fn short_input_errors() {
    let (samples, rate) = load_wav(&corpus("20m_busy/test_01.wav")).unwrap();
    let short = &samples[..3 * rate as usize];
    let err = Ft8LibDecoder::new()
        .decode(Mode::Ft8, short, rate)
        .unwrap_err();
    assert!(matches!(err, DecodeError::TooShort { .. }), "{err:?}");
}

#[test]
fn parallel_decoders_are_safe() {
    let (samples, rate) = load_wav(&corpus("20m_busy/test_01.wav")).unwrap();
    let samples = std::sync::Arc::new(samples);
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let samples = samples.clone();
            std::thread::spawn(move || {
                let mut decoder = Ft8LibDecoder::new();
                for _ in 0..5 {
                    let decodes = decoder.decode(Mode::Ft8, &samples, rate).unwrap();
                    assert!(has_cq(&decodes));
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
}

#[test]
fn dt_follows_wsjtx_convention() {
    // WSJT-X reports DT 0.9 for this signal; raw ft8_lib time is ~1.5 s.
    let (samples, rate) = load_wav(&corpus("20m_busy/test_01.wav")).unwrap();
    let decodes = Ft8LibDecoder::new()
        .decode(Mode::Ft8, &samples, rate)
        .unwrap();
    let cq = decodes
        .iter()
        .find(|d| d.message == "CQ IK4LZH JN54")
        .unwrap();
    assert!((cq.dt_s - 0.9).abs() < 0.3, "dt {}", cq.dt_s);
}
