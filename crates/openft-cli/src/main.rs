//! Developer tools for openft: decode WAV files, benchmark decoders and listen live.

mod bench;
mod format;
mod listen;
mod slot;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use openft_core::{load_wav, Decoder, Mode};
use openft_decoder_ft8lib::{encode, Ft8LibDecoder};

#[derive(Parser)]
#[command(name = "openft-cli", about = "openft developer tools")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Decode WAV files and print the messages found.
    Decode {
        /// Mode of the recordings: ft8 or ft4.
        #[arg(long, default_value = "ft8")]
        mode: Mode,
        /// WAV files, one slot each.
        #[arg(required = true)]
        files: Vec<PathBuf>,
    },
    /// Generate a WAV file with one slot holding a transmission of MESSAGE.
    Encode {
        /// Mode: ft8 or ft4.
        #[arg(long, default_value = "ft8")]
        mode: Mode,
        /// Audio frequency of the lowest tone, in Hz.
        #[arg(long, default_value_t = 1500.0)]
        freq: f32,
        /// Message text, e.g. "CQ PY2XYZ GG66".
        message: String,
        /// Output WAV file (12 kHz, mono, 16-bit).
        output: PathBuf,
    },
    /// List the audio inputs.
    Devices {
        /// Also show virtual and duplicate entries.
        #[arg(long)]
        all: bool,
    },
    /// Listen to an audio input and decode each slot live.
    Listen {
        /// Input id or part of its name (see `devices`).
        #[arg(long)]
        input: String,
        /// Mode: ft8 or ft4.
        #[arg(long, default_value = "ft8")]
        mode: Mode,
        /// Also save each slot as YYMMDD_HHMMSS.wav (12 kHz) in this folder.
        #[arg(long)]
        save: Option<PathBuf>,
    },
    /// Decode every WAV that has a reference .txt next to it and score the result.
    Bench {
        /// Mode of the recordings: ft8 or ft4.
        #[arg(long, default_value = "ft8")]
        mode: Mode,
        /// Folder searched recursively for `X.wav` + `X.txt` pairs.
        dir: PathBuf,
    },
}

fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Decode { mode, files } => decode_files(mode, &files),
        Command::Bench { mode, dir } => bench_dir(mode, &dir),
        Command::Devices { all } => listen::devices(all),
        Command::Listen { input, mode, save } => listen::listen(&input, mode, save),
        Command::Encode {
            mode,
            freq,
            message,
            output,
        } => encode_file(mode, freq, &message, &output),
    }
}

fn decode_files(mode: Mode, files: &[PathBuf]) -> ExitCode {
    let mut decoder = Ft8LibDecoder::new();
    let mut failed = false;
    for path in files {
        println!("{}", path.display());
        let result = load_wav(path)
            .map_err(|e| e.to_string())
            .and_then(|(samples, rate)| {
                decoder
                    .decode(mode, &samples, rate)
                    .map_err(|e| e.to_string())
            });
        match result {
            Ok(mut decodes) => {
                decodes.sort_by(|a, b| a.freq_hz.total_cmp(&b.freq_hz));
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                let slot = format::slot_from_file_name(&name);
                for d in &decodes {
                    println!("{}", format::format_decode(&slot, d));
                }
            }
            Err(e) => {
                eprintln!("{}: {e}", path.display());
                failed = true;
            }
        }
    }
    if failed {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

fn bench_dir(mode: Mode, dir: &Path) -> ExitCode {
    let mut wavs = Vec::new();
    if let Err(e) = collect_wavs(dir, &mut wavs) {
        eprintln!("{}: {e}", dir.display());
        return ExitCode::FAILURE;
    }
    wavs.sort();

    let mut decoder = Ft8LibDecoder::new();
    let mut total = bench::Score::default();
    let mut files = 0;
    println!(
        "{:<40} {:>5} {:>5} {:>5} {:>5} {:>7}",
        "file", "ref", "ok", "miss", "extra", "recall"
    );
    for wav in &wavs {
        let txt = wav.with_extension("txt");
        let Ok(reference) = std::fs::read_to_string(&txt) else {
            continue;
        };
        let decoded = match load_wav(wav)
            .map_err(|e| e.to_string())
            .and_then(|(samples, rate)| {
                decoder
                    .decode(mode, &samples, rate)
                    .map_err(|e| e.to_string())
            }) {
            Ok(decodes) => decodes
                .iter()
                .map(|d| bench::normalize_message(&d.message))
                .collect::<Vec<_>>(),
            Err(e) => {
                eprintln!("{}: {e}", wav.display());
                continue;
            }
        };
        let s = bench::score(&bench::parse_reference(&reference), &decoded);
        let name = wav.strip_prefix(dir).unwrap_or(wav).display().to_string();
        println!(
            "{:<40} {:>5} {:>5} {:>5} {:>5} {:>6.1}%",
            name,
            s.reference,
            s.matched,
            s.missed,
            s.extra,
            s.recall() * 100.0
        );
        total += s;
        files += 1;
    }
    println!(
        "{:<40} {:>5} {:>5} {:>5} {:>5} {:>6.1}%",
        format!("TOTAL ({files} files)"),
        total.reference,
        total.matched,
        total.missed,
        total.extra,
        total.recall() * 100.0
    );
    if files == 0 {
        eprintln!(
            "no .wav files with a matching .txt reference in {}",
            dir.display()
        );
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn collect_wavs(dir: &Path, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.is_dir() {
            collect_wavs(&path, out)?;
        } else if path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
        {
            out.push(path);
        }
    }
    Ok(())
}

fn encode_file(mode: Mode, freq: f32, message: &str, output: &Path) -> ExitCode {
    const RATE: u32 = 12_000;
    let signal = match encode(mode, message, freq, RATE) {
        Ok(signal) => signal,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::FAILURE;
        }
    };
    let audio = slot::slot_audio(mode, &signal, RATE);
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: RATE,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let written = hound::WavWriter::create(output, spec).and_then(|mut w| {
        for s in &audio {
            // 0.5 amplitude leaves headroom when the file is played or mixed
            w.write_sample((s * 0.5 * f32::from(i16::MAX)) as i16)?;
        }
        w.finalize()
    });
    match written {
        Ok(()) => {
            println!("{}: {mode:?} \"{message}\" at {freq} Hz", output.display());
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{}: {e}", output.display());
            ExitCode::FAILURE
        }
    }
}
