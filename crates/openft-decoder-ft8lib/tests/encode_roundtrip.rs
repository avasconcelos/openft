use openft_core::{DecodeError, Decoder, Mode};
use openft_decoder_ft8lib::{encode, Ft8LibDecoder};

/// Places a transmission 0.5 s into a silent slot, like a real transmitter.
fn in_slot(mode: Mode, signal: &[f32], rate: u32) -> Vec<f32> {
    let mut slot = vec![0.0f32; (mode.slot_seconds() * rate as f32) as usize];
    let start = rate as usize / 2;
    slot[start..start + signal.len()].copy_from_slice(signal);
    slot
}

fn roundtrip(mode: Mode, message: &str, freq: f32) {
    let signal = encode(mode, message, freq, 12_000).unwrap();
    let expected = (mode.min_signal_seconds() * 12_000.0).round() as usize;
    assert_eq!(signal.len(), expected);
    assert!(signal.iter().all(|s| s.abs() <= 1.0));
    let decodes = Ft8LibDecoder::new()
        .decode(mode, &in_slot(mode, &signal, 12_000), 12_000)
        .unwrap();
    let d = decodes
        .iter()
        .find(|d| d.message == message)
        .unwrap_or_else(|| panic!("{message} not decoded: {decodes:#?}"));
    assert!((d.freq_hz - freq).abs() < 5.0, "freq {}", d.freq_hz);
    assert!(d.dt_s.abs() < 0.3, "dt {}", d.dt_s);
}

#[test]
fn encode_decode_roundtrip() {
    roundtrip(Mode::Ft8, "CQ PY2XYZ GG66", 1500.0);
}

#[test]
fn encode_decode_roundtrip_report() {
    roundtrip(Mode::Ft8, "PY2XYZ K1ABC -12", 800.0);
}

#[test]
fn encode_decode_roundtrip_ft4() {
    roundtrip(Mode::Ft4, "CQ PY2XYZ GG66", 1200.0);
}

#[test]
fn encode_rejects_garbage() {
    let err = encode(Mode::Ft8, "@@@@", 1500.0, 12_000).unwrap_err();
    assert!(matches!(err, DecodeError::Backend(_)), "{err:?}");
}

#[test]
fn encode_rejects_bad_input() {
    assert!(encode(Mode::Ft8, "CQ PY2XYZ GG66", 5000.0, 12_000).is_err());
    assert_eq!(
        encode(Mode::Ft8, "CQ PY2XYZ GG66", 1500.0, 4_000),
        Err(DecodeError::UnsupportedSampleRate(4_000))
    );
    assert!(encode(Mode::Ft8, "CQ\0PY2XYZ", 1500.0, 12_000).is_err());
}
