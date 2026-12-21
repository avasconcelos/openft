//! openft desktop app: Tauri shell around the receive pipeline.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod applog;
mod detect;
mod diag;
mod leftovers;
mod log;
mod memory;
mod omlog;
mod others;
mod psk;
mod rig;
mod session;
mod settings;
mod share;
mod tx;
mod wsjtx_import;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use openft_audio::Capture;
use openft_clock::ClockStatus;
use openft_core::Mode;
use serde::{Deserialize, Serialize};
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
    rig: Mutex<Option<rig::RigConn>>,
    /// On the air (transmitting or tuning): the radio's meters are read.
    on_air: Arc<AtomicBool>,
    /// Other programs (WSJT-X protocol); set up when the app starts.
    share: Mutex<Option<Arc<share::Share>>>,
    psk: Mutex<Option<Arc<psk::Psk>>>,
    omlog: Mutex<Option<Arc<omlog::Omlog>>>,
    /// Live levels of sound cards for the setup assistant: set to stop them.
    meter: Mutex<Option<Arc<AtomicBool>>>,
}

impl AppState {
    fn psk(&self) -> Option<Arc<psk::Psk>> {
        self.psk.lock().ok()?.clone()
    }
    fn omlog(&self) -> Option<Arc<omlog::Omlog>> {
        self.omlog.lock().ok()?.clone()
    }
    fn share(&self) -> Option<Arc<share::Share>> {
        self.share.lock().ok()?.clone()
    }
}

#[derive(Serialize)]
struct InputOut {
    id: String,
    name: String,
    usb: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ClockOut {
    /// None when the clock could not be checked.
    ok: Option<bool>,
    /// Seconds the computer clock is off (positive = behind).
    offset_s: Option<f64>,
}

/// How often the clock is checked again while openft is open.
const CLOCK_EVERY: Duration = Duration::from_secs(600);

fn clock_out(status: &ClockStatus) -> ClockOut {
    match status {
        ClockStatus::Good { offset_s } => ClockOut {
            ok: Some(true),
            offset_s: Some(*offset_s),
        },
        ClockStatus::Off { offset_s } => ClockOut {
            ok: Some(false),
            offset_s: Some(*offset_s),
        },
        ClockStatus::Unknown(_) => ClockOut {
            ok: None,
            offset_s: None,
        },
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join("settings.json"))
        .map_err(|e| e.to_string())
}

/// Capture volume of an input in percent (the card's, as pavucontrol shows);
/// None when openft cannot set it (no sound server).
#[tauri::command]
fn input_volume(id: String) -> Option<u32> {
    openft_audio::input_volume(&id)
}

/// Sets the capture volume of an input, in percent. Only the computer's sound
/// card changes, never the radio.
#[tauri::command]
fn set_input_volume(id: String, percent: u32) -> Result<(), String> {
    applog::line("audio", &format!("input volume {id} -> {percent}%"));
    openft_audio::set_input_volume(&id, percent)
}

#[tauri::command]
fn list_inputs() -> Result<Vec<InputOut>, String> {
    let list = openft_audio::list_inputs(false).map_err(|e| e.to_string())?;
    Ok(list
        .into_iter()
        .map(|d| InputOut {
            id: d.id,
            name: d.name,
            usb: d.usb_path,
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
            usb: d.usb_path,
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
    let playback = match openft_audio::Playback::start(&output) {
        Ok(p) => Arc::new(p),
        Err(e) => {
            applog::line("audio", &format!("output {output} did not open: {e}"));
            return Err(e.to_string());
        }
    };
    playback.set_gain(gain);
    applog::line(
        "audio",
        &format!(
            "output {output} open, {} Hz, volume {:.0}%",
            playback.rate(),
            gain * 100.0
        ),
    );
    let on_air = state.on_air.clone();
    let emit = Arc::new(move |e: tx::TxEvent| {
        applog::line("tx", &format!("{e:?}"));
        match e {
            tx::TxEvent::OnAir { .. } | tx::TxEvent::Tune { .. } => {
                on_air.store(true, Ordering::Relaxed)
            }
            tx::TxEvent::Off | tx::TxEvent::Halted { .. } => on_air.store(false, Ordering::Relaxed),
            tx::TxEvent::Queued { .. } => {}
        }
        let _ = app.emit("tx", e);
    });
    let tx = tx::Tx::new(playback.clone(), emit);
    // lock order: transmitter, then rig
    let keyer = state
        .rig
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .and_then(rig::RigConn::keyer);
    tx.set_keyer(keyer);
    *slot = Some(Transmitter { playback, tx });
    Ok(())
}

/// Closes the output to the radio (a radio without TX audio). Stops any transmission.
#[tauri::command]
fn close_output(state: State<AppState>) -> Result<(), String> {
    *state.transmitter.lock().map_err(|e| e.to_string())? = None;
    Ok(())
}

fn with_tx<T>(state: &State<AppState>, f: impl FnOnce(&Transmitter) -> T) -> Result<T, String> {
    let slot = state.transmitter.lock().map_err(|e| e.to_string())?;
    slot.as_ref()
        .map(f)
        .ok_or_else(|| "the audio output to the radio is not open".to_string())
}

/// User action: start transmitting `message` in the chosen period.
#[tauri::command]
fn tx_start(
    state: State<AppState>,
    message: String,
    freq: f32,
    even: bool,
    mode: String,
    cat_ptt: bool,
    watchdog_cycles: u32,
) -> Result<(), String> {
    let mode: Mode = mode
        .parse()
        .map_err(|e: openft_core::ParseModeError| e.to_string())?;
    // the person picks it in cycles; never off, so a forgotten transmission always ends
    let watchdog_s = f64::from(watchdog_cycles.max(1)) * f64::from(mode.slot_seconds());
    applog::line(
        "tx",
        &format!("start \"{message}\" {freq:.0} Hz {mode:?} even={even} cat_ptt={cat_ptt} watchdog={watchdog_s:.0}s"),
    );
    with_tx(&state, |t| {
        // without its CAT connection the radio would never key: refuse
        // rather than play audio into a radio that stays on receive
        if cat_ptt && !t.tx.has_keyer() {
            applog::line("tx", "refused: PTT through CAT, but CAT is not connected");
            return Err("PTT is set to CAT, but the radio is not connected".to_string());
        }
        t.tx.start(&message, freq, even, mode, watchdog_s);
        Ok(())
    })
    .inspect_err(|e| applog::line("tx", &format!("refused: {e}")))?
}

/// One line of "Test without transmitting". `ok`: None when it doesn't apply
/// or is only advice.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckItem {
    id: &'static str,
    ok: Option<bool>,
    detail: String,
}

/// "Test without transmitting": everything that can be checked with the
/// radio on receive. Never keys it and never plays audio.
#[tauri::command]
async fn tx_check(
    state: State<'_, AppState>,
    has_cat: bool,
    cat_ptt: bool,
) -> Result<Vec<CheckItem>, String> {
    let mut out = Vec::new();
    // lock order: transmitter, then rig
    let transmitter = state.transmitter.lock().map_err(|e| e.to_string())?;
    let rig = state.rig.lock().map_err(|e| e.to_string())?;
    let item = |id, ok, detail: String| CheckItem { id, ok, detail };
    out.push(match transmitter.as_ref() {
        Some(t) => item("output", Some(true), format!("{} Hz", t.playback.rate())),
        None => item("output", Some(false), String::new()),
    });
    match (has_cat, rig.as_ref()) {
        (false, _) => out.push(item("cat", None, String::new())),
        (true, None) => out.push(item("cat", Some(false), String::new())),
        (true, Some(conn)) => {
            let (reading, ptt, power) = conn.check();
            match reading {
                Ok(rig::RigEvent::State { freq_hz, mode }) => {
                    out.push(item("cat", Some(true), format!("{freq_hz} Hz, {mode}")));
                    let data = mode.starts_with("PKT");
                    out.push(item("mode", data.then_some(true), mode));
                }
                Ok(other) => out.push(item("cat", Some(false), format!("{other:?}"))),
                Err(e) => out.push(item("cat", Some(false), e.to_string())),
            }
            if cat_ptt {
                out.push(match ptt {
                    Ok(Some(true)) => item("pttKeyed", Some(false), String::new()),
                    Ok(_) => item("ptt", Some(conn.keyer().is_some()), String::new()),
                    Err(e) => item("ptt", Some(false), e.to_string()),
                });
            }
            out.push(item(
                "power",
                power.map(|_| true),
                power
                    .map(|p| format!("{:.0}", p * 100.0))
                    .unwrap_or_default(),
            ));
        }
    }
    if !cat_ptt {
        out.push(item("vox", None, String::new()));
    }
    applog::line(
        "check",
        &out.iter()
            .map(|i| format!("{}={:?} {}", i.id, i.ok, i.detail))
            .collect::<Vec<_>>()
            .join(" | "),
    );
    Ok(out)
}

/// User action: a steady tone on the transmit frequency, to set the ALC and
/// check the SWR; ends by itself after a few seconds, or with Stop. openft
/// never changes the radio's power: the operator lowers it on the radio.
#[tauri::command]
fn tx_tune(state: State<AppState>, freq: f32, cat_ptt: bool) -> Result<(), String> {
    applog::line("tx", &format!("tune {freq:.0} Hz cat_ptt={cat_ptt}"));
    let transmitter = state.transmitter.lock().map_err(|e| e.to_string())?;
    let t = transmitter
        .as_ref()
        .ok_or("the audio output to the radio is not open")?;
    if cat_ptt && !t.tx.has_keyer() {
        applog::line("tx", "refused: PTT through CAT, but CAT is not connected");
        return Err("PTT is set to CAT, but the radio is not connected".to_string());
    }
    t.tx.tune(freq);
    Ok(())
}

/// Auto-sequence: change the message being sent. Never starts a transmission.
#[tauri::command]
fn tx_update(state: State<AppState>, message: String) -> Result<(), String> {
    with_tx(&state, |t| t.tx.update(&message))
}

#[tauri::command]
// async: runs off the main thread, so the screen never freezes while the
// radio is being taken off the air
async fn tx_halt(state: State<'_, AppState>) -> Result<(), String> {
    let t0 = std::time::Instant::now();
    applog::line("tx", "stop");
    let r = with_tx(&state, |t| t.tx.halt());
    applog::line(
        "tx",
        &format!("stop done in {} ms", t0.elapsed().as_millis()),
    );
    r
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
fn save_settings(app: AppHandle, state: State<AppState>, settings: Settings) -> Result<(), String> {
    settings::save(&settings_path(&app)?, &settings).map_err(|e| e.to_string())?;
    if let Some(s) = state.share() {
        s.configure(&settings.share, &settings.callsign);
    }
    if let Some(p) = state.psk() {
        p.configure(&settings.psk, &settings.callsign, &settings.grid);
    }
    if let Some(o) = state.omlog() {
        o.configure(&settings.omlog, &settings.callsign, &settings.grid);
    }
    Ok(())
}

/// What the screen shows, for the other programs (WSJT-X "Status").
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusIn {
    dial_hz: u64,
    mode: String,
    dx_call: String,
    dx_grid: String,
    report: String,
    tx_enabled: bool,
    transmitting: bool,
    rx_hz: u32,
    tx_hz: u32,
    my_call: String,
    my_grid: String,
    tx_message: String,
    radio: String,
}

#[tauri::command]
fn share_status(state: State<AppState>, status: StatusIn) {
    if let Some(p) = state.psk() {
        p.set_dial(status.dial_hz);
    }
    if let (Some(o), true) = (state.omlog(), status.transmitting) {
        o.transmitting(
            &status.tx_message,
            &status.mode,
            status.dial_hz,
            &status.dx_grid,
        );
    }
    if let Some(s) = state.share() {
        let tr_period_s = if status.mode == "FT4" { 7 } else { 15 };
        s.send(&openft_wsjtx::Message::Status(openft_wsjtx::Status {
            dial_hz: status.dial_hz,
            mode: status.mode.clone(),
            dx_call: status.dx_call,
            report: status.report,
            tx_mode: status.mode,
            tx_enabled: status.tx_enabled,
            transmitting: status.transmitting,
            decoding: false,
            rx_df: status.rx_hz,
            tx_df: status.tx_hz,
            de_call: status.my_call,
            de_grid: status.my_grid,
            dx_grid: status.dx_grid,
            tx_watchdog: false,
            sub_mode: String::new(),
            fast_mode: false,
            special_op_mode: 0,
            freq_tolerance: u32::MAX,
            tr_period_s,
            config_name: status.radio,
            tx_message: status.tx_message,
        }));
    }
}

#[derive(Serialize)]
struct ModelOut {
    id: u32,
    maker: String,
    name: String,
}

/// Radio models Hamlib knows.
/// Everything that helps tell what went wrong; also saved next to the log.
/// Runs off the main thread: listing devices and asking rigctld take a moment.
#[tauri::command]
async fn diagnostics(app: AppHandle, ui: String) -> Result<(String, String), String> {
    let settings = settings::load(&settings_path(&app)?);
    let text = diag::report(&settings, &ui);
    let path = app
        .path()
        .app_log_dir()
        .map_err(|e| e.to_string())?
        .join("diagnostics.txt");
    std::fs::write(&path, &text).map_err(|e| e.to_string())?;
    Ok((text, path.display().to_string()))
}

/// A line from the screen for the log (e.g. how late decodes showed).
#[tauri::command]
fn log_ui(line: String) {
    applog::line("screen", &line);
}

/// The screen is ready: how long opening took, and which steps ran past their deadline.
#[tauri::command]
fn app_ready(phases: String) {
    let slow = if phases.is_empty() {
        String::new()
    } else {
        format!(" (slow: {phases})")
    };
    applog::line(
        "start",
        &format!("ready in {} ms{slow}", memory::since_start_ms()),
    );
}

/// om-ingestion's settings on this computer, to take over from it.
#[tauri::command]
async fn find_om_ingestion(app: AppHandle) -> Option<omlog::IngestionFound> {
    omlog::find_ingestion(&app.path().home_dir().ok()?)
}

/// WSJT-X's settings and log on this computer, to take over from it.
#[tauri::command]
async fn find_wsjtx(app: AppHandle) -> Option<wsjtx_import::Found> {
    let p = app.path();
    wsjtx_import::find(
        &p.config_dir().ok()?,
        &p.local_data_dir().ok()?,
        &p.home_dir().ok()?,
    )
}

#[tauri::command]
async fn rig_models(app: AppHandle) -> Result<Vec<ModelOut>, String> {
    let list = off_main(app, |_| openft_rig::models().map_err(|e| e.to_string())).await?;
    Ok(list
        .into_iter()
        .map(|m| ModelOut {
            id: m.id,
            maker: m.maker,
            name: m.name,
        })
        .collect())
}

#[derive(Serialize)]
struct PortOut {
    path: String,
    name: String,
    usb: Option<String>,
}

/// Serial ports a radio can be on.
#[tauri::command]
fn rig_ports() -> Vec<PortOut> {
    openft_rig::ports()
        .into_iter()
        .map(|p| PortOut {
            path: p.path,
            name: p.name,
            usb: p.usb,
        })
        .collect()
}

/// Connects to the radio (closing any earlier connection) and returns its
/// first reading. Model 0 just disconnects.
/// Programs in the way of the radio on `port` ("" = any serial port), and
/// om-ingestion. Only lists them.
#[tauri::command]
async fn in_the_way(port: String) -> Vec<others::Other> {
    tauri::async_runtime::spawn_blocking(move || others::in_the_way(&port))
        .await
        .unwrap_or_default()
}

/// Closes what is in the way of the radio on `port`, once the person agreed.
#[tauri::command]
async fn clear_way(port: String) -> Vec<others::Other> {
    tauri::async_runtime::spawn_blocking(move || {
        let list = others::in_the_way(&port);
        if !list.is_empty() {
            applog::line(
                "rig",
                &format!("closing what is in the way of the radio: {list:?}"),
            );
            others::stop(&list);
        }
        list
    })
    .await
    .unwrap_or_default()
}

/// Runs `f` off the main thread: a command there freezes the screen while
/// it waits (starting rigctld, a radio that does not answer).
async fn off_main<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rig_connect(
    app: AppHandle,
    rig: rig::RigSettings,
) -> Result<Option<rig::RigEvent>, String> {
    off_main(app, move |app| rig_connect_now(app, rig)).await
}

fn rig_connect_now(
    app: &AppHandle,
    rig: rig::RigSettings,
) -> Result<Option<rig::RigEvent>, String> {
    let state = app.state::<AppState>();
    let app = app.clone();
    // lock order: transmitter, then rig
    let transmitter = state.transmitter.lock().map_err(|e| e.to_string())?;
    let mut slot = state.rig.lock().map_err(|e| e.to_string())?;
    // stops any transmission and unkeys through the old connection
    if let Some(t) = transmitter.as_ref() {
        t.tx.set_keyer(None);
    }
    *slot = None; // frees the serial port first
    if rig.model == 0 {
        return Ok(None);
    }
    applog::line(
        "rig",
        &format!(
            "connect model {} port {} baud {} ptt {:?}",
            rig.model, rig.port, rig.baud, rig.ptt
        ),
    );
    let lost = AtomicBool::new(false);
    let emit = Arc::new(move |e: rig::RigEvent| {
        // the radio is read every second: log only the changes
        let now_lost = matches!(e, rig::RigEvent::Lost { .. });
        if now_lost != lost.swap(now_lost, Ordering::Relaxed) {
            applog::line("rig", &format!("{e:?}"));
        }
        let _ = app.emit("rig", e);
    });
    let (conn, first) =
        rig::RigConn::open_watched(&rig, emit, state.on_air.clone()).map_err(|e| {
            applog::line("rig", &format!("connect failed: {e}"));
            e.to_string()
        })?;
    applog::line("rig", &format!("connected: {first:?}"));
    if let Some(t) = transmitter.as_ref() {
        t.tx.set_keyer(conn.keyer());
    }
    *slot = Some(conn);
    Ok(Some(first))
}

/// Live level of each input in `ids`, as "meter" events ({ id: dB }) about
/// six times a second, until [`meter_stop`] or the next `meter_start`. Only
/// listens: the sound cards are opened for capture.
#[tauri::command]
fn meter_start(app: AppHandle, state: State<AppState>, ids: Vec<String>) -> Result<(), String> {
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(old) = state
        .meter
        .lock()
        .map_err(|e| e.to_string())?
        .replace(stop.clone())
    {
        old.store(true, Ordering::Relaxed);
    }
    std::thread::spawn(move || {
        let captures: Vec<(String, Capture)> = ids
            .into_iter()
            .filter_map(|id| Some((id.clone(), Capture::start(&id).ok()?)))
            .collect();
        let mut last: std::collections::HashMap<String, f32> = Default::default();
        while !stop.load(Ordering::Relaxed) {
            for (id, c) in &captures {
                while let Ok(openft_audio::AudioEvent::Block { level_db, .. }) =
                    c.blocks().try_recv()
                {
                    last.insert(id.clone(), level_db);
                }
            }
            let _ = app.emit("meter", &last);
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    });
    Ok(())
}

#[tauri::command]
fn meter_stop(state: State<AppState>) {
    if let Some(old) = state.meter.lock().ok().and_then(|mut m| m.take()) {
        old.store(true, Ordering::Relaxed);
    }
}

/// What "Find the radio" found; each part None when not found.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Found {
    port: Option<String>,
    baud: Option<u32>,
    freq_hz: Option<u64>,
    input: Option<String>,
    output: Option<String>,
    how: Option<detect::How>,
}

/// Finds the CAT port and the sound card of a radio of `model`, without
/// unplugging anything and without transmitting. Disconnects the radio
/// openft is using first, so its port can be tried too. `claimed`: inputs
/// other radios already use.
#[tauri::command]
async fn find_radio(
    state: State<'_, AppState>,
    model: u32,
    bauds: Vec<u32>,
    claimed: Vec<String>,
) -> Result<Found, String> {
    free_ports(&state)?;
    tauri::async_runtime::spawn_blocking(move || find_radio_now(model, &bauds, &claimed))
        .await
        .map_err(|e| e.to_string())
}

/// Lets go of the radio openft is using, so its port can be tried. Refused
/// while transmitting.
fn free_ports(state: &AppState) -> Result<(), String> {
    if state.on_air.load(Ordering::Relaxed) {
        return Err("openft is transmitting".into());
    }
    // lock order: transmitter, then rig
    let transmitter = state.transmitter.lock().map_err(|e| e.to_string())?;
    let mut slot = state.rig.lock().map_err(|e| e.to_string())?;
    if let Some(t) = transmitter.as_ref() {
        t.tx.set_keyer(None);
    }
    *slot = None;
    Ok(())
}

/// Asks a radio of `model` on `port` at `baud` for its frequency; None when
/// it does not answer. Only reads.
#[tauri::command]
async fn probe_port(
    state: State<'_, AppState>,
    model: u32,
    port: String,
    baud: u32,
) -> Result<Option<u64>, String> {
    free_ports(&state)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
    tauri::async_runtime::spawn_blocking(move || {
        detect::probe(model, &port, &[baud], deadline).map(|(_, hz)| hz)
    })
    .await
    .map_err(|e| e.to_string())
}

fn find_radio_now(model: u32, bauds: &[u32], claimed: &[String]) -> Found {
    applog::line("detect", &format!("model {model} bauds {bauds:?}"));
    // each serial device once, under its best name (udev links come first)
    let mut seen = std::collections::HashSet::new();
    let ports: Vec<openft_rig::Port> = openft_rig::ports()
        .into_iter()
        .filter(|p| {
            seen.insert(std::fs::canonicalize(&p.path).unwrap_or_else(|_| p.path.clone().into()))
        })
        .collect();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let tries: Vec<_> = ports
        .into_iter()
        .map(|p| {
            let bauds = bauds.to_vec();
            std::thread::spawn(move || (detect::probe(model, &p.path, &bauds, deadline), p))
        })
        .collect();
    let cat = tries
        .into_iter()
        .filter_map(|t| t.join().ok())
        .find_map(|(r, p)| r.map(|(baud, hz)| (p, baud, hz)));
    let devs = |list: Result<Vec<openft_audio::InputDevice>, _>| -> Vec<detect::Dev> {
        list.unwrap_or_default()
            .into_iter()
            .map(|d| detect::Dev {
                id: d.id,
                usb: d.usb_path,
            })
            .collect()
    };
    let inputs = devs(openft_audio::list_inputs(false));
    let outputs = devs(openft_audio::list_outputs(false));
    let cat_usb = cat.as_ref().and_then(|(p, _, _)| p.usb.clone());
    let pick = detect::pick_audio(cat_usb.as_deref(), &inputs, claimed);
    let input_usb = pick
        .as_ref()
        .and_then(|(id, _)| inputs.iter().find(|d| &d.id == id))
        .and_then(|d| d.usb.clone());
    let found = Found {
        port: cat.as_ref().map(|(p, _, _)| p.path.clone()),
        baud: cat.as_ref().map(|(_, b, _)| *b),
        freq_hz: cat.as_ref().map(|(_, _, hz)| *hz),
        output: input_usb.and_then(|k| detect::output_for(&k, &outputs)),
        how: pick.as_ref().map(|(_, h)| *h),
        input: pick.map(|(id, _)| id),
    };
    applog::line(
        "detect",
        &format!(
            "found port {:?} baud {:?} input {:?} output {:?} how {:?}",
            found.port, found.baud, found.input, found.output, found.how
        ),
    );
    found
}

/// Tunes the radio. Does not transmit.
#[tauri::command]
async fn rig_set_freq(app: AppHandle, hz: u64) -> Result<(), String> {
    off_main(app, move |app| {
        let state = app.state::<AppState>();
        let slot = state.rig.lock().map_err(|e| e.to_string())?;
        let conn = slot.as_ref().ok_or("the radio is not connected")?;
        conn.set_frequency(hz).map_err(|e| e.to_string())
    })
    .await
}

fn log_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("log.adi"))
        .map_err(|e| e.to_string())
}

/// Adds a finished contact to the log; returns it with its country filled in.
#[tauri::command]
fn log_contact(
    app: AppHandle,
    state: State<AppState>,
    contact: log::Contact,
) -> Result<log::Contact, String> {
    let mut contact = contact.normalized();
    if let Some(c) = openft_core::country_of(&contact.call) {
        contact.country = Some(c.name.clone());
        contact.flag = c.flag.clone();
    }
    log::append(&log_path(&app)?, &contact).map_err(|e| e.to_string())?;
    if let Some(s) = state.share() {
        tell_logged(&s, &contact);
    }
    if let Some(o) = state.omlog() {
        o.contact(&contact);
    }
    Ok(contact)
}

/// Tells the other programs about a logged contact, both ways WSJT-X does.
fn tell_logged(s: &share::Share, c: &log::Contact) {
    use openft_wsjtx::{Message, QsoLogged};
    s.send(&Message::QsoLogged(QsoLogged {
        off_ms: c.end_ms,
        dx_call: c.call.clone(),
        dx_grid: c.grid.clone().unwrap_or_default(),
        tx_hz: c.freq_hz.round() as u64,
        // WSJT-X says "FT4" here, not the ADIF pair
        mode: c.effective_mode(),
        report_sent: c.rst_sent.clone(),
        report_rcvd: c.rst_rcvd.clone(),
        on_ms: c.start_ms,
        my_call: c.my_call.clone(),
        my_grid: c.my_grid.clone(),
        ..Default::default()
    }));
    let v = openft_core::adif_version();
    s.send(&Message::LoggedAdif(format!(
        "<adif_ver:{}>{v}<programid:6>openft<eoh>\n{}",
        v.len(),
        log::to_adif(c)
    )));
}

/// Every logged contact, oldest first.
#[tauri::command]
fn get_log(app: AppHandle) -> Result<Vec<log::Contact>, String> {
    log::read(&log_path(&app)?).map_err(|e| e.to_string())
}

/// Edits or deletes contacts: only the changed ones are sent; returns those added.
#[tauri::command]
fn change_log(
    app: AppHandle,
    remove: Vec<log::Contact>,
    add: Vec<log::Contact>,
) -> Result<Vec<log::Contact>, String> {
    log::change(&log_path(&app)?, &remove, add).map_err(|e| e.to_string())
}

/// Adds the contacts of the ADIF file at `path` that are not logged yet.
#[tauri::command]
fn import_log(app: AppHandle, path: PathBuf) -> Result<log::ImportReport, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&bytes);
    log::import(&log_path(&app)?, &text).map_err(|e| e.to_string())
}

/// Empties the log after copying it to a dated file; returns that file.
#[tauri::command]
fn clear_log(app: AppHandle) -> Result<Option<PathBuf>, String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as i64;
    log::clear(&log_path(&app)?, now).map_err(|e| e.to_string())
}

/// Writes some contacts (filtered or selected by the user) to `path`.
#[tauri::command]
fn export_contacts(path: PathBuf, contacts: Vec<log::Contact>) -> Result<usize, String> {
    log::export(&path, &contacts).map_err(|e| e.to_string())?;
    Ok(contacts.len())
}

/// Copies the log to `path` (chosen by the user).
#[tauri::command]
fn export_log(app: AppHandle, path: PathBuf) -> Result<usize, String> {
    let from = log_path(&app)?;
    let n = log::read(&from).map_err(|e| e.to_string())?.len();
    if n == 0 {
        return Err("no contacts in the log yet".into());
    }
    std::fs::copy(&from, &path).map_err(|e| e.to_string())?;
    Ok(n)
}

/// Starts (or restarts) listening on `input`.
#[tauri::command]
fn start_listening(
    app: AppHandle,
    state: State<AppState>,
    input: String,
    mode: String,
) -> Result<(), String> {
    let mode: Mode = mode
        .parse()
        .map_err(|e: openft_core::ParseModeError| e.to_string())?;
    let mut slot = state.listening.lock().map_err(|e| e.to_string())?;
    if let Some(old) = slot.take() {
        old.stop.store(true, Ordering::Relaxed);
        let _ = old.thread.join();
    }
    let capture = Capture::start(&input).map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let app2 = app.clone();
    let shared = state.share();
    let psk = state.psk();
    let omlog = state.omlog();
    let thread = std::thread::spawn(move || {
        let emit = Arc::new(move |e: session::Event| {
            if let (
                Some(s),
                session::Event::Slot {
                    start_ms, decodes, ..
                },
            ) = (&shared, &e)
            {
                s.send_decodes(*start_ms, decodes, mode);
            }
            if let (
                Some(p),
                session::Event::Slot {
                    start_ms, decodes, ..
                },
            ) = (&psk, &e)
            {
                p.add(*start_ms, decodes, mode);
            }
            if let (
                Some(o),
                session::Event::Slot {
                    start_ms, decodes, ..
                },
            ) = (&omlog, &e)
            {
                o.decodes(*start_ms, decodes);
            }
            if let session::Event::Audio { lost } = &e {
                match lost {
                    Some(why) => applog::line("audio", &format!("input lost: {why}")),
                    None => applog::line("audio", "input back"),
                }
            }
            let _ = app2.emit("rx", e);
        });
        session::run(capture.blocks(), mode, &stop2, emit);
    });
    *slot = Some(Listening { stop, thread });

    std::thread::spawn(move || {
        let status = openft_clock::check(openft_clock::DEFAULT_SERVER, Duration::from_secs(3));
        let _ = app.emit("clock", clock_out(&status));
    });
    Ok(())
}

fn main() {
    memory::started();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState::default())
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                applog::init(&dir);
            }
            applog::log_panics();
            applog::line(
                "start",
                &format!(
                    "openft {} on {} {}",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS,
                    std::env::consts::ARCH
                ),
            );
            memory::start_logging();
            // the Windows installer carries Hamlib; elsewhere it comes with the system
            if let Ok(dir) = app.path().resource_dir() {
                openft_rig::use_hamlib_dir(dir.join("hamlib"));
            }
            // the clock can slip while openft is open (a time service that corrects only now and then):
            // look again every 10 minutes, not only when listening starts
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(CLOCK_EVERY);
                let status =
                    openft_clock::check(openft_clock::DEFAULT_SERVER, Duration::from_secs(3));
                let _ = handle.emit("clock", clock_out(&status));
            });
            // before anything opens a radio: our own rigctld left by a crash
            #[cfg(target_os = "linux")]
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                leftovers::reap(&dir.join("rigctld.pids"));
            }
            // a log written with an older ADIF table follows the current one
            if let Ok(path) = log_path(app.handle()) {
                match log::upgrade(&path) {
                    Ok(true) => applog::line("log", "rewritten for the current ADIF mode table"),
                    Ok(false) => {}
                    Err(e) => applog::line("log", &format!("ADIF upgrade failed: {e}")),
                }
            }
            let handle = app.handle().clone();
            let emit = Arc::new(move |r: share::Request| {
                let _ = handle.emit("share", r);
            });
            // without the socket openft still works, it just shares nothing
            if let Ok(s) = share::Share::start(emit) {
                if let Ok(path) = settings_path(app.handle()) {
                    let cfg = settings::load(&path);
                    s.configure(&cfg.share, &cfg.callsign);
                }
                *app.state::<AppState>().share.lock().unwrap() = Some(Arc::new(s));
            }
            let handle = app.handle().clone();
            if let Ok(p) = psk::Psk::start(move |st| {
                let _ = handle.emit("psk", st);
            }) {
                if let Ok(path) = settings_path(app.handle()) {
                    let cfg = settings::load(&path);
                    p.configure(&cfg.psk, &cfg.callsign, &cfg.grid);
                }
                *app.state::<AppState>().psk.lock().unwrap() = Some(Arc::new(p));
            }
            if let Ok(dir) = app.path().app_data_dir() {
                let handle = app.handle().clone();
                let o = omlog::Omlog::start(dir.join("omlog-pending.json"), move |st| {
                    let _ = handle.emit("omlog", st);
                });
                if let Ok(path) = settings_path(app.handle()) {
                    let cfg = settings::load(&path);
                    o.configure(&cfg.omlog, &cfg.callsign, &cfg.grid);
                }
                *app.state::<AppState>().omlog.lock().unwrap() = Some(Arc::new(o));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_ready,
            list_inputs,
            in_the_way,
            clear_way,
            input_volume,
            set_input_volume,
            list_outputs,
            get_settings,
            save_settings,
            start_listening,
            open_output,
            close_output,
            tx_start,
            tx_update,
            tx_halt,
            tx_tune,
            tx_check,
            find_radio,
            probe_port,
            meter_start,
            meter_stop,
            tx_gain,
            log_contact,
            get_log,
            export_log,
            change_log,
            find_wsjtx,
            find_om_ingestion,
            diagnostics,
            log_ui,
            import_log,
            export_contacts,
            clear_log,
            rig_models,
            rig_ports,
            rig_connect,
            rig_set_freq,
            share_status
        ])
        .build(tauri::generate_context!())
        .expect("error while running openft")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // never leave the radio on the air: stop TX (unkeying it),
                // then close the radio connection and its rigctld
                let state = app.state::<AppState>();
                if let Ok(mut t) = state.transmitter.lock() {
                    *t = None;
                }
                if let Ok(mut r) = state.rig.lock() {
                    *r = None;
                };
                // tells the other programs openft closed
                if let Ok(mut s) = state.share.lock() {
                    *s = None;
                };
            }
        });
}
