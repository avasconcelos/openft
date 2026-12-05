//! Live listening: capture audio, cut it into slots and decode each one.

use std::io::Write;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use openft_audio::{list_inputs, AudioEvent, Capture};
use openft_clock::ClockStatus;
use openft_core::{Decoder, Mode, SlotCollector, SlotId, SLOT_SAMPLE_RATE};
use openft_decoder_ft8lib::Ft8LibDecoder;

use crate::format::format_decode;

/// Input level below this is too weak for good decodes (WSJT-X scale, dB).
const LEVEL_LOW_DB: f32 = 30.0;
/// Input level above this risks clipping.
const LEVEL_HIGH_DB: f32 = 60.0;

pub fn devices(all: bool) -> ExitCode {
    match list_inputs(all) {
        Ok(list) if list.is_empty() => {
            eprintln!("Nenhuma entrada de áudio encontrada.");
            ExitCode::FAILURE
        }
        Ok(list) => {
            for d in list {
                let tag = if d.is_virtual { "  (virtual)" } else { "" };
                println!("{}\n    {}{tag}", d.name, d.id);
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

pub fn clock_line(status: &ClockStatus) -> String {
    match status {
        ClockStatus::Good { offset_s } => {
            // round first and add 0.0 so tiny negatives print "+0.00", not "-0.00"
            let shown = (offset_s * 100.0).round() / 100.0 + 0.0;
            format!("Relógio certo ({shown:+.2} s)")
        }
        ClockStatus::Off { offset_s } => {
            let dir = if *offset_s > 0.0 {
                "atrasado"
            } else {
                "adiantado"
            };
            format!(
                "Relógio {dir} {:.1} s: ajuste antes de transmitir",
                offset_s.abs()
            )
        }
        ClockStatus::Unknown(_) => "Não consegui conferir o relógio".to_string(),
    }
}

pub fn level_line(db: f32) -> String {
    let verdict = if db < LEVEL_LOW_DB {
        "baixo"
    } else if db > LEVEL_HIGH_DB {
        "alto demais"
    } else {
        "bom"
    };
    format!("Entrada {:>2.0} dB  {verdict}", db)
}

pub fn listen(input: &str, mode: Mode) -> ExitCode {
    println!(
        "{}",
        clock_line(&openft_clock::check(
            openft_clock::DEFAULT_SERVER,
            Duration::from_secs(3)
        ))
    );

    let capture = match Capture::start(input) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            eprintln!("Veja as entradas disponíveis com: openft-cli devices");
            return ExitCode::FAILURE;
        }
    };

    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    if let Err(e) = ctrlc::set_handler(move || stop2.store(true, Ordering::Relaxed)) {
        eprintln!("{e}");
    }

    // decoding runs apart so the capture loop never falls behind
    let (slot_tx, slot_rx) = mpsc::channel::<(SlotId, Vec<f32>)>();
    let decoder_thread = std::thread::spawn(move || {
        let mut decoder = Ft8LibDecoder::new();
        for (slot, samples) in slot_rx {
            let result = decoder.decode(slot.mode, &samples, SLOT_SAMPLE_RATE);
            let mut lines: Vec<String> = match result {
                Ok(mut decodes) => {
                    decodes.sort_by(|a, b| a.freq_hz.total_cmp(&b.freq_hz));
                    decodes
                        .iter()
                        .map(|d| format_decode(&slot.label(), d))
                        .collect()
                }
                Err(e) => vec![format!("{} erro: {e}", slot.label())],
            };
            if lines.is_empty() {
                lines.push(format!("{}  (nada decodificado)", slot.label()));
            }
            print!("\r\x1b[2K");
            for l in lines {
                println!("{l}");
            }
            let _ = std::io::stdout().flush();
        }
    });

    let mut collector = SlotCollector::new(mode);
    let mut last_print = Instant::now() - Duration::from_secs(1);
    let mut peak = 0.0f32;
    while !stop.load(Ordering::Relaxed) {
        match capture.blocks().recv_timeout(Duration::from_millis(200)) {
            Ok(AudioEvent::Block {
                first_sample_time,
                samples,
                level_db,
            }) => {
                peak = peak.max(level_db);
                if last_print.elapsed() >= Duration::from_secs(1) {
                    print!("\r\x1b[2K{}", level_line(peak));
                    let _ = std::io::stdout().flush();
                    last_print = Instant::now();
                    peak = 0.0;
                }
                if let Some(slot) = collector.push(first_sample_time, &samples) {
                    let _ = slot_tx.send(slot);
                }
            }
            Ok(AudioEvent::Lost(reason)) => {
                println!("\r\x1b[2KPerdi a entrada de áudio ({reason}). Tentando de novo...");
            }
            Ok(AudioEvent::Restored) => println!("\r\x1b[2KEntrada de áudio de volta."),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(slot_tx);
    drop(capture);
    let _ = decoder_thread.join();
    println!("\r\x1b[2KParado.");
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_lines() {
        assert_eq!(
            clock_line(&ClockStatus::Good { offset_s: -0.001 }),
            "Relógio certo (+0.00 s)"
        );
        assert_eq!(
            clock_line(&ClockStatus::Good { offset_s: 0.12 }),
            "Relógio certo (+0.12 s)"
        );
        assert_eq!(
            clock_line(&ClockStatus::Off { offset_s: 0.8 }),
            "Relógio atrasado 0.8 s: ajuste antes de transmitir"
        );
        assert_eq!(
            clock_line(&ClockStatus::Off { offset_s: -1.5 }),
            "Relógio adiantado 1.5 s: ajuste antes de transmitir"
        );
        assert_eq!(
            clock_line(&ClockStatus::Unknown("x".into())),
            "Não consegui conferir o relógio"
        );
    }

    #[test]
    fn level_thresholds() {
        assert_eq!(level_line(25.0), "Entrada 25 dB  baixo");
        assert_eq!(level_line(42.0), "Entrada 42 dB  bom");
        assert_eq!(level_line(65.0), "Entrada 65 dB  alto demais");
    }
}
