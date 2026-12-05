//! Developer tools for openft: decode WAV files and benchmark decoders.

mod format;

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use openft_core::{load_wav, Decoder, Mode};
use openft_decoder_ft8lib::Ft8LibDecoder;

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
}

fn main() -> ExitCode {
    match Cli::parse().command {
        Command::Decode { mode, files } => decode_files(mode, &files),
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
