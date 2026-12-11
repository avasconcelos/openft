//! Receive pipeline: audio blocks in, waterfall lines, levels and slot decodes out.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;

use openft_audio::AudioEvent;
use openft_core::{
    bin_hz, Decoder, Mode, SlotCollector, Spectrum, SLOT_SAMPLE_RATE, SPECTRUM_MAX_HZ,
};
use openft_decoder_ft8lib::Ft8LibDecoder;
use serde::Serialize;

/// FFT size for the waterfall: 2.9 Hz per bin at 12 kHz, like WSJT-X.
pub const FFT_SIZE: usize = 4096;
/// Waterfall lines per second.
pub const LINES_PER_SECOND: usize = 8;
/// Lines sent together: each event costs the window a lot (it goes through its main thread), so 4 a second, not 8.
pub const LINES_PER_EVENT: usize = 2;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DecodeOut {
    pub snr: i32,
    pub dt: f32,
    pub freq: f32,
    pub message: String,
    /// Country of the station that sent the message (cty.dat name).
    pub country: Option<String>,
    /// Flag code for that country (flag-icons), e.g. "br".
    pub flag: Option<String>,
}

/// The station that sent `message`: the call after CQ (and its target,
/// if any), else the second word.
pub fn sender_of(message: &str) -> Option<&str> {
    let is_grid = |w: &str| {
        let b = w.as_bytes();
        w != "RR73"
            && b.len() == 4
            && b[..2].iter().all(|c| (b'A'..=b'R').contains(c))
            && b[2..].iter().all(u8::is_ascii_digit)
    };
    let t: Vec<&str> = message.split_whitespace().collect();
    match t.as_slice() {
        ["CQ", _target, call, _grid] => Some(call),
        ["CQ", call, last] if is_grid(last) => Some(call),
        ["CQ", _target, call] => Some(call),
        ["CQ", call] => Some(call),
        [_, from, ..] => Some(from),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    /// Input level in dB (WSJT-X scale), about once a second.
    Level { db: f32 },
    /// Waterfall lines, oldest first, each in dB per bin from 0 Hz up to `max_hz`.
    Spectrum { bin_hz: f32, lines: Vec<Vec<f32>> },
    /// Decodes of one slot, sorted by frequency.
    Slot {
        label: String,
        start_ms: i64,
        decodes: Vec<DecodeOut>,
        /// When the decoding ended (Unix ms), to see how long the screen takes.
        decoded_ms: i64,
    },
    /// The audio input dropped (`lost` holds the reason) or came back.
    Audio { lost: Option<String> },
}

fn now_ms() -> i64 {
    (crate::tx::now_s() * 1000.0) as i64
}

fn country(message: &str) -> Option<&'static openft_core::Country> {
    sender_of(message).and_then(openft_core::country_of)
}

/// Runs until `stop` is set or the event channel closes.
pub fn run(
    blocks: &Receiver<AudioEvent>,
    mode: Mode,
    stop: &AtomicBool,
    emit: Arc<dyn Fn(Event) + Send + Sync>,
) {
    let (slot_tx, slot_rx) = std::sync::mpsc::channel::<(openft_core::SlotId, Vec<f32>)>();
    let emit2 = emit.clone();
    let decoder = std::thread::spawn(move || {
        let mut decoder = Ft8LibDecoder::new();
        for (id, samples) in slot_rx {
            let ready_ms = now_ms();
            // a failed decode shows as an empty slot
            let mut decodes = decoder
                .decode(id.mode, &samples, SLOT_SAMPLE_RATE)
                .unwrap_or_default();
            decodes.sort_by(|a, b| a.freq_hz.total_cmp(&b.freq_hz));
            let decoded_ms = now_ms();
            // late audio or a slow decode is what makes decodes show late
            crate::applog::line(
                "decode",
                &format!(
                    "slot {}: {} decodes, audio complete at +{:.2} s, decoded in {} ms",
                    id.label(),
                    decodes.len(),
                    (ready_ms - id.start_ms) as f64 / 1000.0,
                    decoded_ms - ready_ms
                ),
            );
            emit2(Event::Slot {
                label: id.label(),
                start_ms: id.start_ms,
                decoded_ms,
                decodes: decodes
                    .into_iter()
                    .map(|d| DecodeOut {
                        snr: d.snr_db.round() as i32,
                        dt: d.dt_s,
                        freq: d.freq_hz,
                        country: country(&d.message).map(|c| c.name.clone()),
                        flag: country(&d.message).and_then(|c| c.flag.clone()),
                        message: d.message,
                    })
                    .collect(),
            });
        }
    });

    let mut collector = SlotCollector::new(mode);
    let mut spectrum = Spectrum::new(FFT_SIZE);
    let bins = (SPECTRUM_MAX_HZ / bin_hz(FFT_SIZE)) as usize;
    let hop = SLOT_SAMPLE_RATE as usize / LINES_PER_SECOND;
    let mut window: Vec<f32> = Vec::with_capacity(FFT_SIZE * 2);
    let mut since_line = 0;
    let mut lines: Vec<Vec<f32>> = Vec::with_capacity(LINES_PER_EVENT);
    let (mut peak, mut level_samples) = (0.0f32, 0);
    while !stop.load(Ordering::Relaxed) {
        let ev = match blocks.recv_timeout(Duration::from_millis(100)) {
            Ok(ev) => ev,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        match ev {
            AudioEvent::Block {
                first_sample_time,
                samples,
                level_db,
            } => {
                peak = peak.max(level_db);
                level_samples += samples.len();
                if level_samples >= SLOT_SAMPLE_RATE as usize {
                    emit(Event::Level { db: peak });
                    (peak, level_samples) = (0.0, 0);
                }
                window.extend_from_slice(&samples);
                since_line += samples.len();
                if window.len() > FFT_SIZE {
                    window.drain(..window.len() - FFT_SIZE);
                }
                if since_line >= hop && window.len() == FFT_SIZE {
                    since_line -= hop;
                    let mut line = spectrum.line(&window);
                    line.truncate(bins);
                    lines.push(line);
                    if lines.len() == LINES_PER_EVENT {
                        emit(Event::Spectrum {
                            bin_hz: bin_hz(FFT_SIZE),
                            lines: std::mem::take(&mut lines),
                        });
                    }
                }
                if let Some(slot) = collector.push(first_sample_time, &samples) {
                    let _ = slot_tx.send(slot);
                }
            }
            AudioEvent::Lost(reason) => emit(Event::Audio { lost: Some(reason) }),
            AudioEvent::Restored => emit(Event::Audio { lost: None }),
        }
    }
    drop(slot_tx);
    let _ = decoder.join();
}

#[cfg(test)]
mod tests {
    use super::*;
    use openft_core::UtcInstant;
    use std::sync::Mutex;

    #[test]
    fn sender_is_the_calling_station() {
        assert_eq!(sender_of("CQ PY4KS GH80"), Some("PY4KS"));
        assert_eq!(sender_of("CQ DX PY4KS GH80"), Some("PY4KS"));
        assert_eq!(sender_of("CQ NA K1ABC FN42"), Some("K1ABC"));
        assert_eq!(sender_of("CQ K1ABC"), Some("K1ABC"));
        assert_eq!(sender_of("PY4KS K1ABC -10"), Some("K1ABC"));
        assert_eq!(sender_of("TNX"), None);
    }

    #[test]
    fn pipeline_decodes_a_slot_and_draws_waterfall() {
        let rate = SLOT_SAMPLE_RATE;
        let signal =
            openft_decoder_ft8lib::encode(Mode::Ft8, "CQ PY2XYZ GG66", 1500.0, rate).unwrap();
        let slot0 = 1_765_000_005.0; // a multiple of 15 s
        let mut audio = vec![0.0f32; 15 * rate as usize];
        audio[6000..6000 + signal.len()].copy_from_slice(&signal);

        let (tx, rx) = std::sync::mpsc::channel();
        for (i, chunk) in audio.chunks(600).enumerate() {
            let t = slot0 + (i * 600) as f64 / f64::from(rate);
            tx.send(AudioEvent::Block {
                first_sample_time: UtcInstant(t),
                samples: chunk.to_vec(),
                level_db: 45.0,
            })
            .unwrap();
        }
        tx.send(AudioEvent::Lost("x".into())).unwrap();
        drop(tx);

        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        run(
            &rx,
            Mode::Ft8,
            &AtomicBool::new(false),
            Arc::new(move |e| sink.lock().unwrap().push(e)),
        );

        let events = events.lock().unwrap();
        let slot = events.iter().find_map(|e| match e {
            Event::Slot { label, decodes, .. } => Some((label.clone(), decodes.clone())),
            _ => None,
        });
        let (label, decodes) = slot.expect("a slot event");
        assert_eq!(label.len(), 6);
        assert!(
            decodes.iter().any(|d| d.message == "CQ PY2XYZ GG66"
                && (d.freq - 1500.0).abs() < 10.0
                && d.flag.as_deref() == Some("br")),
            "{decodes:?}"
        );
        let lines: usize = events
            .iter()
            .filter_map(|e| match e {
                Event::Spectrum { lines, .. } => Some(lines.len()),
                _ => None,
            })
            .sum();
        assert!((100..=125).contains(&lines), "{lines} lines");
        assert!(events.iter().all(
            |e| !matches!(e, Event::Spectrum { lines, .. } if lines.len() != LINES_PER_EVENT)
        ));
        assert!(events
            .iter()
            .any(|e| matches!(e, Event::Level { db } if *db == 45.0)));
        assert!(events.contains(&Event::Audio {
            lost: Some("x".into())
        }));
    }
}
