//! Sending contacts and live decodes to om-logger, the operator's own web
//! log. Off until the operator turns it on and gives the address and an API
//! key. Contacts are never lost: they wait in a file until om-logger takes
//! them. Decodes are live: when om-logger can't be reached they are dropped.

use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use openft_pskreporter::sender;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

use crate::log::{date_time, Contact};
use crate::session::DecodeOut;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OmlogSettings {
    pub enabled: bool,
    /// Where om-logger's API answers, e.g. "https://log.example.org/api".
    pub url: String,
    /// An om-logger API key ("omlog_…").
    pub key: String,
}

/// What went wrong talking to om-logger.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    /// om-logger refused the key: openft stops trying until it changes.
    KeyRefused,
    /// Nothing answers at that address as om-logger: same.
    BadAddress,
    /// No connection; openft keeps trying.
    Offline,
    /// om-logger answered with an error; openft keeps trying.
    Server,
    /// om-logger refused one contact as invalid; it was dropped.
    Rejected,
}

/// What the screen shows.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmlogStatus {
    /// The live decode connection is up.
    pub online: bool,
    /// Contacts om-logger took since openft started.
    pub sent: u32,
    /// Contacts waiting to be sent.
    pub pending: u32,
    pub problem: Option<Problem>,
    /// The error as it came, for the tooltip.
    pub detail: String,
}

const HEARTBEAT: Duration = Duration::from_secs(10);
const MAX_WAIT: Duration = Duration::from_secs(60);
const TIMEOUT: Duration = Duration::from_secs(10);

/// The two decode streams om-logger keeps apart: everything heard (rx), and
/// the contact in progress, ours and what is sent to us (tx).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Dir {
    Rx = 0,
    Tx = 1,
}

/// The API base as typed, without trailing slashes; https when no scheme.
fn base(url: &str) -> String {
    let u = url.trim().trim_end_matches('/');
    if u.starts_with("http://") || u.starts_with("https://") {
        u.to_string()
    } else {
        format!("https://{u}")
    }
}

fn qso_url(url: &str) -> String {
    format!("{}/ingestion/qso", base(url))
}

fn ws_url(url: &str, dir: Dir) -> String {
    let b = base(url);
    let b = b
        .strip_prefix("https://")
        .map(|r| format!("wss://{r}"))
        .or_else(|| b.strip_prefix("http://").map(|r| format!("ws://{r}")))
        .unwrap_or(b);
    let path = match dir {
        Dir::Rx => "rx",
        Dir::Tx => "tx",
    };
    format!("{b}/ingestion/{path}")
}

/// "YYYYMMDD", "HHMMSS" to "YYYY-MM-DD", "HH:MM:SS".
fn iso(ms: i64) -> (String, String) {
    let (d, t) = date_time(ms);
    (
        format!("{}-{}-{}", &d[0..4], &d[4..6], &d[6..8]),
        format!("{}:{}:{}", &t[0..2], &t[2..4], &t[4..6]),
    )
}

/// A logged contact as om-logger's QsoRequest.
fn qso_json(c: &Contact) -> Value {
    let (date, on) = iso(c.start_ms);
    let (_, off) = iso(c.end_ms);
    // the ADIF pair (MFSK + FT4); om-logger normalizes the same way
    let m = openft_core::normalize_adif_mode(&c.mode, c.submode.as_deref());
    json!({
        "callsign": c.call,
        "qsoDate": date,
        "timeOn": on,
        "timeOff": off,
        "band": c.band,
        "freq": format!("{:.6}", c.freq_hz / 1e6),
        "mode": m.mode,
        "submode": m.submode,
        "rstSent": c.rst_sent,
        "rstRcvd": c.rst_rcvd,
        "gridsquare": c.grid,
        "stationCallsign": c.my_call,
        "myGridsquare": c.my_grid,
    })
}

/// Whether a message is addressed to us ("PY4KS K1ABC -10").
fn to_me(message: &str, me: &str) -> bool {
    let first = message.split_whitespace().next().unwrap_or("");
    !me.is_empty() && first.trim_matches(['<', '>']).eq_ignore_ascii_case(me)
}

/// One decode, as om-logger's live view takes it.
fn decode_json(start_ms: i64, d: &DecodeOut, my_grid: &str) -> Value {
    let (call, grid) = sender(&d.message).unwrap_or_default();
    let (_, t) = date_time(start_ms);
    let mut p = json!({
        "time": t,
        "db": d.snr,
        "dt": (f64::from(d.dt) * 10.0).round() / 10.0,
        "message": d.message,
        "frequency": d.freq.max(0.0).round() as i64,
        "timestamp": start_ms,
    });
    if !call.is_empty() {
        p["callsign"] = call.into();
    }
    if !grid.is_empty() {
        p["gridLocator"] = grid.into();
    }
    if !my_grid.is_empty() {
        p["myGridLocator"] = my_grid.into();
    }
    json!({ "type": "decode", "payload": p })
}

/// What we are transmitting, shown as "TX" in om-logger's live view.
fn tx_json(
    now_ms: i64,
    message: &str,
    dial_hz: u64,
    me: &str,
    my_grid: &str,
    dx_grid: &str,
) -> Value {
    let (_, t) = date_time(now_ms);
    let mut p = json!({
        "time": t,
        "db": 0,
        "message": message,
        "frequency": dial_hz,
        "callsign": me,
        "timestamp": now_ms,
        "isOwnTransmission": true,
    });
    if !my_grid.is_empty() {
        p["myGridLocator"] = my_grid.into();
    }
    if !dx_grid.is_empty() {
        p["gridLocator"] = dx_grid.into();
    }
    json!({ "type": "decode", "payload": p })
}

/// om-ingestion's settings on this computer, to take over from it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestionFound {
    pub url: String,
    pub key: String,
    pub callsign: String,
    pub grid: String,
}

/// The server om-ingestion's installer comes from, its address when none is saved.
const INGESTION_SERVER: &str = "https://omlogger.qsl.br/api";

/// Reads om-ingestion's config.json; only worth offering with a key in it.
pub fn parse_ingestion(text: &str) -> Option<IngestionFound> {
    let v: Value = serde_json::from_str(text).ok()?;
    let get = |k: &str| {
        v.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
    };
    let key = get("apiKey");
    if key.is_empty() {
        return None;
    }
    let url = if !get("backendBaseUrl").is_empty() {
        get("backendBaseUrl").trim_end_matches('/').to_string()
    } else if !get("backendUrl").is_empty() {
        let u = get("backendUrl").trim_end_matches('/');
        u.strip_suffix("/ingestion/qso").unwrap_or(u).to_string()
    } else if !get("backendWsUrl").is_empty() {
        let ws = get("backendWsUrl");
        let host = ws
            .split("://")
            .nth(1)
            .unwrap_or("")
            .split('/')
            .next()
            .unwrap_or("");
        let scheme = if ws.starts_with("wss") {
            "https"
        } else {
            "http"
        };
        format!("{scheme}://{host}")
    } else {
        INGESTION_SERVER.to_string()
    };
    Some(IngestionFound {
        url,
        key: key.to_string(),
        callsign: get("myCallsign").to_ascii_uppercase(),
        grid: get("myGrid").to_string(),
    })
}

/// om-ingestion keeps its settings in ~/.om-ingestion/config.json.
pub fn find_ingestion(home: &std::path::Path) -> Option<IngestionFound> {
    parse_ingestion(&std::fs::read_to_string(home.join(".om-ingestion").join("config.json")).ok()?)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn load_pending(path: &PathBuf) -> Vec<Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_pending(path: &PathBuf, pending: &[Value]) {
    if pending.is_empty() {
        let _ = std::fs::remove_file(path);
    } else if let Ok(t) = serde_json::to_string(pending) {
        let _ = std::fs::write(path, t);
    }
}

/// How an HTTP status from om-logger reads.
fn problem_of(code: u16) -> Problem {
    match code {
        // the handshake interceptor refuses with a plain 200 instead of 101
        200 | 401 | 403 => Problem::KeyRefused,
        404 | 405 => Problem::BadAddress,
        400 | 422 => Problem::Rejected,
        _ => Problem::Server,
    }
}

/// Problems openft can't get past by trying again.
fn stops(p: Problem) -> bool {
    matches!(p, Problem::KeyRefused | Problem::BadAddress)
}

struct State {
    on: bool,
    url: String,
    key: String,
    my_call: String,
    my_grid: String,
    /// Bumped on every change of settings, so the workers start over.
    generation: u64,
    pending: Vec<Value>,
    status: OmlogStatus,
    /// Last transmission sent: (message, slot), once per slot.
    last_tx: (String, i64),
}

struct Shared {
    state: Mutex<State>,
    wake: Condvar,
    emit: Box<dyn Fn(OmlogStatus) + Send + Sync>,
    path: PathBuf,
}

impl Shared {
    fn report(&self, f: impl FnOnce(&mut OmlogStatus)) {
        let Ok(mut g) = self.state.lock() else { return };
        let before = g.status.clone();
        f(&mut g.status);
        g.status.pending = g.pending.len() as u32;
        if g.status != before {
            (self.emit)(g.status.clone());
        }
    }
}

pub struct Omlog {
    shared: Arc<Shared>,
    decodes: SyncSender<(Dir, String)>,
}

impl Omlog {
    /// Starts the two workers: one sends contacts, one keeps the decode streams.
    /// `pending` is the file where unsent contacts wait.
    pub fn start(pending: PathBuf, emit: impl Fn(OmlogStatus) + Send + Sync + 'static) -> Omlog {
        let queue = load_pending(&pending);
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                on: false,
                url: String::new(),
                key: String::new(),
                my_call: String::new(),
                my_grid: String::new(),
                generation: 0,
                status: OmlogStatus {
                    pending: queue.len() as u32,
                    ..Default::default()
                },
                pending: queue,
                last_tx: (String::new(), 0),
            }),
            wake: Condvar::new(),
            emit: Box::new(emit),
            path: pending,
        });
        // live data: when the stream is down or slow, decodes are dropped
        let (tx, rx) = sync_channel(512);
        let s = shared.clone();
        std::thread::spawn(move || send_contacts(&s));
        let s = shared.clone();
        std::thread::spawn(move || stream_decodes(&s, rx));
        Omlog {
            shared,
            decodes: tx,
        }
    }

    pub fn configure(&self, cfg: &OmlogSettings, callsign: &str, grid: &str) {
        let Ok(mut g) = self.shared.state.lock() else {
            return;
        };
        let on = cfg.enabled && !cfg.url.trim().is_empty() && !cfg.key.trim().is_empty();
        let (url, key) = (cfg.url.trim().to_string(), cfg.key.trim().to_string());
        let changed = on != g.on || url != g.url || key != g.key;
        if changed {
            g.generation += 1;
            g.status.problem = None;
            g.status.detail.clear();
            g.status.online = false;
        }
        g.on = on;
        g.url = url;
        g.key = key;
        g.my_call = callsign.trim().to_ascii_uppercase();
        g.my_grid = grid.trim().to_string();
        let status = changed.then(|| g.status.clone());
        drop(g);
        if let Some(st) = status {
            (self.shared.emit)(st);
        }
        self.shared.wake.notify_all();
    }

    /// Queues a logged contact; it stays queued (on disk) until om-logger takes it.
    pub fn contact(&self, c: &Contact) {
        let Ok(mut g) = self.shared.state.lock() else {
            return;
        };
        if !g.on {
            return;
        }
        g.pending.push(qso_json(c));
        save_pending(&self.shared.path, &g.pending);
        drop(g);
        self.shared.report(|_| {});
        self.shared.wake.notify_all();
    }

    pub fn decodes(&self, start_ms: i64, decodes: &[DecodeOut]) {
        let Ok(g) = self.shared.state.lock() else {
            return;
        };
        if !g.on {
            return;
        }
        let (me, grid) = (g.my_call.clone(), g.my_grid.clone());
        drop(g);
        for d in decodes {
            let dir = if to_me(&d.message, &me) {
                Dir::Tx
            } else {
                Dir::Rx
            };
            let _ = self
                .decodes
                .try_send((dir, decode_json(start_ms, d, &grid).to_string()));
        }
    }

    /// The screen's state, as it comes; a transmission goes out once per slot.
    pub fn transmitting(&self, message: &str, mode: &str, dial_hz: u64, dx_grid: &str) {
        let message = message.trim();
        if message.is_empty() {
            return;
        }
        let now = now_ms();
        let slot = now / if mode == "FT4" { 7_500 } else { 15_000 };
        let Ok(mut g) = self.shared.state.lock() else {
            return;
        };
        if !g.on || (g.last_tx.0 == message && g.last_tx.1 == slot) {
            return;
        }
        g.last_tx = (message.to_string(), slot);
        let json = tx_json(now, message, dial_hz, &g.my_call, &g.my_grid, dx_grid);
        drop(g);
        let _ = self.decodes.try_send((Dir::Tx, json.to_string()));
    }
}

/// Waits `d` (or until the settings change, without `d`).
fn pause(s: &Shared, generation: u64, d: Option<Duration>) {
    let Ok(g) = s.state.lock() else { return };
    let same = |g: &mut State| g.generation == generation;
    match d {
        Some(d) => drop(s.wake.wait_timeout_while(g, d, same)),
        None => drop(s.wake.wait_while(g, same)),
    }
}

fn send_contacts(s: &Shared) {
    let mut wait = Duration::from_secs(1);
    loop {
        let (url, key, first, generation) = {
            let Ok(g) = s.state.lock() else { return };
            let Ok(g) = s.wake.wait_while(g, |g| !g.on || g.pending.is_empty()) else {
                return;
            };
            (
                g.url.clone(),
                g.key.clone(),
                g.pending[0].clone(),
                g.generation,
            )
        };
        let result = ureq::post(&qso_url(&url))
            .set("X-API-Key", &key)
            .timeout(TIMEOUT)
            .send_json(&first);
        let failed = match result {
            Ok(_) => None,
            Err(ureq::Error::Status(code, r)) => Some((
                problem_of(code),
                format!("HTTP {code}: {}", r.into_string().unwrap_or_default()),
            )),
            Err(e) => Some((Problem::Offline, e.to_string())),
        };
        let taken = matches!(failed, None | Some((Problem::Rejected, _)));
        if taken {
            if let Ok(mut g) = s.state.lock() {
                if g.pending.first() == Some(&first) {
                    g.pending.remove(0);
                    save_pending(&s.path, &g.pending);
                }
            }
        }
        match failed {
            None => {
                wait = Duration::from_secs(1);
                s.report(|st| {
                    st.sent += 1;
                    if st.problem.is_some_and(|p| !stops(p)) {
                        st.problem = None;
                        st.detail.clear();
                    }
                });
            }
            Some((p, detail)) => {
                s.report(|st| {
                    st.problem = Some(p);
                    st.detail = detail;
                });
                if stops(p) {
                    // until the address or key changes
                    pause(s, generation, None);
                } else if p != Problem::Rejected {
                    pause(s, generation, Some(wait));
                    wait = (wait * 2).min(MAX_WAIT);
                }
            }
        }
    }
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

fn connect(url: &str, key: &str, dir: Dir) -> Result<Socket, (Problem, String)> {
    let mut req = ws_url(url, dir)
        .into_client_request()
        .map_err(|e| (Problem::BadAddress, e.to_string()))?;
    req.headers_mut().insert(
        "X-API-Key",
        key.parse()
            .map_err(|_| (Problem::KeyRefused, "invalid key".to_string()))?,
    );
    match tungstenite::connect(req) {
        Ok((ws, _)) => {
            let tcp = match ws.get_ref() {
                MaybeTlsStream::Plain(t) => Some(t),
                MaybeTlsStream::Rustls(t) => Some(t.get_ref()),
                _ => None,
            };
            if let Some(t) = tcp {
                let _ = t.set_write_timeout(Some(TIMEOUT));
            }
            Ok(ws)
        }
        Err(tungstenite::Error::Http(r)) => {
            let code = r.status().as_u16();
            Err((problem_of(code), format!("HTTP {code}")))
        }
        Err(tungstenite::Error::Url(e)) => Err((Problem::BadAddress, e.to_string())),
        Err(e) => Err((Problem::Offline, e.to_string())),
    }
}

fn stream_decodes(s: &Shared, rx: Receiver<(Dir, String)>) {
    let mut socks: [Option<Socket>; 2] = [None, None];
    let mut seen = u64::MAX;
    let mut stopped = false;
    let mut next_try = Instant::now();
    let mut wait = Duration::from_secs(1);
    let mut last_beat = Instant::now();
    loop {
        let item = match rx.recv_timeout(HEARTBEAT.saturating_sub(last_beat.elapsed())) {
            Ok(item) => Some(item),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let (on, url, key, generation) = {
            let Ok(g) = s.state.lock() else { return };
            (g.on, g.url.clone(), g.key.clone(), g.generation)
        };
        if generation != seen {
            seen = generation;
            socks = [None, None];
            stopped = false;
            next_try = Instant::now();
            wait = Duration::from_secs(1);
        }
        if !on || stopped {
            continue;
        }
        if socks.iter().any(Option::is_none) && Instant::now() >= next_try {
            for dir in [Dir::Rx, Dir::Tx] {
                if socks[dir as usize].is_some() {
                    continue;
                }
                match connect(&url, &key, dir) {
                    Ok(ws) => socks[dir as usize] = Some(ws),
                    Err((p, detail)) => {
                        stopped = stops(p);
                        next_try = Instant::now() + wait;
                        wait = (wait * 2).min(MAX_WAIT);
                        s.report(|st| {
                            st.online = false;
                            st.problem = Some(p);
                            st.detail = detail;
                        });
                        break;
                    }
                }
            }
            if socks.iter().all(Option::is_some) {
                wait = Duration::from_secs(1);
                last_beat = Instant::now() - HEARTBEAT; // say hello right away
                s.report(|st| {
                    st.online = true;
                    if st.problem.is_some_and(|p| p != Problem::Rejected) {
                        st.problem = None;
                        st.detail.clear();
                    }
                });
            }
        }
        let mut send = |dir: Dir, text: String| {
            if let Some(ws) = &mut socks[dir as usize] {
                if ws.send(Message::text(text)).is_err() {
                    socks[dir as usize] = None;
                }
            }
        };
        if let Some((dir, text)) = item {
            send(dir, text);
        }
        if last_beat.elapsed() >= HEARTBEAT {
            last_beat = Instant::now();
            let beat = json!({ "type": "heartbeat", "timestamp": now_ms() }).to_string();
            send(Dir::Rx, beat.clone());
            send(Dir::Tx, beat);
        }
        if socks.iter().any(Option::is_none) {
            s.report(|st| st.online = false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(message: &str) -> DecodeOut {
        DecodeOut {
            snr: -12,
            dt: 0.14,
            freq: 1234.4,
            message: message.into(),
            country: None,
            flag: None,
        }
    }

    #[test]
    fn addresses_follow_the_base_url() {
        assert_eq!(
            qso_url("https://log.example.org/api/"),
            "https://log.example.org/api/ingestion/qso"
        );
        assert_eq!(
            ws_url("https://log.example.org/api", Dir::Rx),
            "wss://log.example.org/api/ingestion/rx"
        );
        assert_eq!(
            ws_url("http://localhost:8080", Dir::Tx),
            "ws://localhost:8080/ingestion/tx"
        );
        assert_eq!(
            ws_url(" log.example.org/api ", Dir::Tx),
            "wss://log.example.org/api/ingestion/tx"
        );
    }

    #[test]
    fn a_contact_becomes_a_qso_request() {
        let c = Contact {
            call: "K1ABC".into(),
            grid: Some("FN42".into()),
            band: "20m".into(),
            freq_hz: 14_075_234.0,
            mode: "FT4".into(),
            submode: None,
            rst_sent: "-10".into(),
            rst_rcvd: "-12".into(),
            start_ms: 1_700_000_015_000,
            end_ms: 1_700_000_075_000,
            my_call: "PY4KS".into(),
            my_grid: "GH80".into(),
            country: None,
            flag: None,
            extra: Default::default(),
        };
        let j = qso_json(&c);
        assert_eq!(j["callsign"], "K1ABC");
        assert_eq!(j["qsoDate"], "2023-11-14");
        assert_eq!(j["timeOn"], "22:13:35");
        assert_eq!(j["timeOff"], "22:14:35");
        assert_eq!(j["freq"], "14.075234");
        assert_eq!(j["gridsquare"], "FN42");
        assert_eq!(j["stationCallsign"], "PY4KS");
        assert_eq!(j["myGridsquare"], "GH80");
        assert_eq!((&j["mode"], &j["submode"]), (&json!("MFSK"), &json!("FT4")));
    }

    #[test]
    fn a_decode_carries_who_sent_it() {
        let j = decode_json(1_700_000_015_000, &d("CQ K1ABC FN42"), "GH80");
        assert_eq!(j["type"], "decode");
        let p = &j["payload"];
        assert_eq!(p["time"], "221335");
        assert_eq!(p["db"], -12);
        assert_eq!(p["dt"], 0.1);
        assert_eq!(p["callsign"], "K1ABC");
        assert_eq!(p["gridLocator"], "FN42");
        assert_eq!(p["myGridLocator"], "GH80");
        assert_eq!(p["frequency"], 1234);
        assert!(p.get("isOwnTransmission").is_none());
    }

    #[test]
    fn messages_to_us_go_to_the_contact_stream() {
        assert!(to_me("PY4KS K1ABC -10", "PY4KS"));
        assert!(to_me("<PY4KS> K1ABC RR73", "PY4KS"));
        assert!(!to_me("CQ PY4KS GH80", "PY4KS"));
        assert!(!to_me("K1ABC PY4KS R-08", "PY4KS"));
        assert!(!to_me("PY4KS K1ABC -10", ""));
    }

    #[test]
    fn our_transmission_is_marked_as_ours() {
        let p = &tx_json(
            1_700_000_015_000,
            "K1ABC PY4KS GH80",
            14_074_000,
            "PY4KS",
            "GH80",
            "FN42",
        )["payload"];
        assert_eq!(p["isOwnTransmission"], true);
        assert_eq!(p["frequency"], 14_074_000);
        assert_eq!(p["callsign"], "PY4KS");
        assert_eq!(p["gridLocator"], "FN42");
    }

    #[test]
    fn refused_keys_and_wrong_addresses_stop_the_retries() {
        assert_eq!(problem_of(401), Problem::KeyRefused);
        assert_eq!(problem_of(200), Problem::KeyRefused);
        assert_eq!(problem_of(404), Problem::BadAddress);
        assert_eq!(problem_of(400), Problem::Rejected);
        assert_eq!(problem_of(502), Problem::Server);
        assert!(stops(Problem::KeyRefused) && stops(Problem::BadAddress));
        assert!(!stops(Problem::Offline) && !stops(Problem::Server));
    }

    #[test]
    fn unsent_contacts_survive_a_restart() {
        let path = std::env::temp_dir().join(format!("omlog-pending-{}.json", std::process::id()));
        save_pending(&path, &[json!({"callsign": "K1ABC"})]);
        assert_eq!(load_pending(&path), vec![json!({"callsign": "K1ABC"})]);
        save_pending(&path, &[]);
        assert!(!path.exists());
        assert!(load_pending(&path).is_empty());
    }

    #[test]
    fn om_ingestion_settings_are_taken_over() {
        let f = parse_ingestion(r#"{"apiKey":"omlog_abc","myCallsign":"py4ks","myGrid":"GH80AC"}"#)
            .unwrap();
        assert_eq!(f.url, "https://omlogger.qsl.br/api");
        assert_eq!(f.key, "omlog_abc");
        assert_eq!(f.callsign, "PY4KS");
        assert_eq!(f.grid, "GH80AC");
        let f = parse_ingestion(r#"{"apiKey":"k","backendBaseUrl":"http://10.0.0.2:8080/api/"}"#)
            .unwrap();
        assert_eq!(f.url, "http://10.0.0.2:8080/api");
        let f = parse_ingestion(r#"{"apiKey":"k","backendUrl":"https://x.org/api/ingestion/qso"}"#)
            .unwrap();
        assert_eq!(f.url, "https://x.org/api");
        let f =
            parse_ingestion(r#"{"apiKey":"k","backendWsUrl":"wss://x.org/ingestion/rx"}"#).unwrap();
        assert_eq!(f.url, "https://x.org");
        assert!(parse_ingestion(r#"{"myCallsign":"PY4KS"}"#).is_none());
        assert!(parse_ingestion("not json").is_none());
    }

    #[test]
    fn it_is_off_by_default() {
        let cfg: OmlogSettings = serde_json::from_str("{}").unwrap();
        assert!(!cfg.enabled);
    }
}
