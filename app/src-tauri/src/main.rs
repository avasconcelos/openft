//! openft desktop app: Tauri shell around the receive pipeline.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod session;
mod settings;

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

#[derive(Default)]
struct AppState {
    listening: Mutex<Option<Listening>>,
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
            get_settings,
            save_settings,
            start_listening
        ])
        .run(tauri::generate_context!())
        .expect("error while running openft");
}
