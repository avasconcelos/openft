//! openft desktop app: Tauri shell around the receive pipeline.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod session;
mod settings;
mod tx;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use openft_audio::Capture;
use openft_clock::ClockStatus;
use openft_core::Mode;
use serde::Serialize;
use settings::Settings;
use tauri::{AppHandle, Emitter, Manager, State};

struct Listening {
    stop: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

struct Transmitter {
    playback: Arc<openft_audio::Playback>,
    tx: tx::Tx,
}

#[derive(Default)]
struct AppState {
    listening: Mutex<Option<Listening>>,
    transmitter: Mutex<Option<Transmitter>>,
}

#[derive(Serialize)]
struct InputOut {
    id: String,
    name: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ClockOut {
    /// None when the clock could not be checked.
    ok: Option<bool>,
    text: String,
}

fn clock_out(status: &ClockStatus) -> ClockOut {
    match status {
        ClockStatus::Good { .. } => ClockOut {
            ok: Some(true),
            text: "Relógio certo".into(),
        },
        ClockStatus::Off { offset_s } => {
            let dir = if *offset_s > 0.0 {
                "atrasado"
            } else {
                "adiantado"
            };
            ClockOut {
                ok: Some(false),
                text: format!("Relógio {dir} {:.1} s", offset_s.abs()),
            }
        }
        ClockStatus::Unknown(_) => ClockOut {
            ok: None,
            text: "Relógio não conferido".into(),
        },
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_inputs() -> Result<Vec<InputOut>, String> {
    let list = openft_audio::list_inputs(false).map_err(|e| e.to_string())?;
    Ok(list
        .into_iter()
        .map(|d| InputOut {
            id: d.id,
            name: d.name,
        })
        .collect())
}

#[tauri::command]
fn list_outputs() -> Result<Vec<InputOut>, String> {
    let list = openft_audio::list_outputs(false).map_err(|e| e.to_string())?;
    Ok(list
        .into_iter()
        .map(|d| InputOut {
            id: d.id,
            name: d.name,
        })
        .collect())
}

/// Opens (or reopens) the output that feeds the radio. Opening does not transmit.
#[tauri::command]
fn open_output(
    app: AppHandle,
    state: State<AppState>,
    output: String,
    gain: f32,
) -> Result<(), String> {
    let mut slot = state.transmitter.lock().map_err(|e| e.to_string())?;
    *slot = None; // halts and closes the old one first
    let playback = Arc::new(openft_audio::Playback::start(&output).map_err(|e| e.to_string())?);
    playback.set_gain(gain);
    let emit = Arc::new(move |e: tx::TxEvent| {
        let _ = app.emit("tx", e);
    });
    let tx = tx::Tx::new(playback.clone(), emit);
    *slot = Some(Transmitter { playback, tx });
    Ok(())
}

fn with_tx<T>(state: &State<AppState>, f: impl FnOnce(&Transmitter) -> T) -> Result<T, String> {
    let slot = state.transmitter.lock().map_err(|e| e.to_string())?;
    slot.as_ref()
        .map(f)
        .ok_or_else(|| "A saída de áudio para o rádio não está aberta".to_string())
}

/// User action: start transmitting `message` in the chosen period.
#[tauri::command]
fn tx_start(state: State<AppState>, message: String, freq: f32, even: bool) -> Result<(), String> {
    with_tx(&state, |t| t.tx.start(&message, freq, even))
}

/// Auto-sequence: change the message being sent. Never starts a transmission.
#[tauri::command]
fn tx_update(state: State<AppState>, message: String) -> Result<(), String> {
    with_tx(&state, |t| t.tx.update(&message))
}

#[tauri::command]
fn tx_halt(state: State<AppState>) -> Result<(), String> {
    with_tx(&state, |t| t.tx.halt())
}

#[tauri::command]
fn tx_gain(state: State<AppState>, gain: f32) -> Result<(), String> {
    with_tx(&state, |t| t.playback.set_gain(gain))
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Result<Settings, String> {
    Ok(settings::load(&settings_path(&app)?))
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    settings::save(&settings_path(&app)?, &settings).map_err(|e| e.to_string())
}

/// Starts (or restarts) listening on `input`.
#[tauri::command]
fn start_listening(app: AppHandle, state: State<AppState>, input: String) -> Result<(), String> {
    let mut slot = state.listening.lock().map_err(|e| e.to_string())?;
    if let Some(old) = slot.take() {
        old.stop.store(true, Ordering::Relaxed);
        let _ = old.thread.join();
    }
    let capture = Capture::start(&input).map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let app2 = app.clone();
    let thread = std::thread::spawn(move || {
        let emit = Arc::new(move |e: session::Event| {
            let _ = app2.emit("rx", e);
        });
        session::run(capture.blocks(), Mode::Ft8, &stop2, emit);
    });
    *slot = Some(Listening { stop, thread });

    std::thread::spawn(move || {
        let status = openft_clock::check(openft_clock::DEFAULT_SERVER, Duration::from_secs(3));
        let _ = app.emit("clock", clock_out(&status));
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            list_inputs,
            list_outputs,
            get_settings,
            save_settings,
            start_listening,
            open_output,
            tx_start,
            tx_update,
            tx_halt,
            tx_gain
        ])
        .run(tauri::generate_context!())
        .expect("error while running openft");
}
