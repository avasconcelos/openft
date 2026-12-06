//! Reporting heard stations to PSK Reporter, so the operator (and everyone)
//! sees where their signal path reaches. On by default once the callsign and
//! grid are set; nothing is sent without them.

use std::net::{ToSocketAddrs, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use openft_core::Mode;
use openft_pskreporter::{sender, Receiver, Reporter, Spot, SERVER};
use serde::{Deserialize, Serialize};

use crate::session::DecodeOut;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PskSettings {
    pub enabled: bool,
}

impl Default for PskSettings {
    fn default() -> Self {
        PskSettings { enabled: true }
    }
}

/// What the screen shows about reporting.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PskStatus {
    /// Spots sent since openft started.
    pub sent: u32,
    /// When the last datagram went out (Unix ms).
    pub last_ms: i64,
}

struct Inner {
    reporter: Reporter,
    on: bool,
    rx: Receiver,
    dial_hz: u64,
}

pub struct Psk {
    inner: Arc<Mutex<Inner>>,
}

fn now_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn random() -> u32 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    nanos ^ std::process::id().rotate_left(16)
}

/// Spots from one slot's decodes: real frequency (dial + offset), without
/// our own transmissions heard back, and none when the dial is unknown.
pub fn spots(
    start_ms: i64,
    decodes: &[DecodeOut],
    mode: Mode,
    dial_hz: u64,
    own: &str,
) -> Vec<Spot> {
    if dial_hz == 0 {
        return Vec::new();
    }
    let mode = match mode {
        Mode::Ft8 => "FT8",
        Mode::Ft4 => "FT4",
    };
    decodes
        .iter()
        .filter_map(|d| {
            let (call, locator) = sender(&d.message)?;
            (!call.eq_ignore_ascii_case(own)).then(|| Spot {
                callsign: call,
                freq_hz: (dial_hz + d.freq.max(0.0).round() as u64) as u32,
                snr: d.snr.clamp(-128, 127) as i8,
                mode: mode.into(),
                locator,
                time_s: (start_ms / 1000) as u32,
            })
        })
        .collect()
}

impl Psk {
    /// Opens the socket (one source port for the whole run, as the server
    /// keys its templates on it) and sends whatever is due every second.
    pub fn start(emit: impl Fn(PskStatus) + Send + 'static) -> std::io::Result<Psk> {
        let sock = UdpSocket::bind("0.0.0.0:0")?;
        let inner = Arc::new(Mutex::new(Inner {
            reporter: Reporter::new(now_s(), random()),
            on: false,
            rx: Receiver {
                software: format!("openft {}", env!("CARGO_PKG_VERSION")),
                ..Default::default()
            },
            dial_hz: 0,
        }));
        let shared = inner.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));
            let Some((datagram, sent)) = shared.lock().ok().and_then(|mut g| {
                let Inner {
                    reporter, on, rx, ..
                } = &mut *g;
                if !*on {
                    return None;
                }
                reporter.due(now_s(), rx).map(|p| (p, reporter.sent()))
            }) else {
                continue;
            };
            // no internet: these spots are lost, the next ones may go
            if let Some(addr) = SERVER
                .to_socket_addrs()
                .ok()
                .and_then(|mut a| a.find(|a| a.is_ipv4()))
            {
                if sock.send_to(&datagram, addr).is_ok() {
                    let last_ms = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    emit(PskStatus { sent, last_ms });
                }
            }
        });
        Ok(Psk { inner })
    }

    /// Turns reporting on or off; it stays off until callsign and grid are known.
    pub fn configure(&self, cfg: &PskSettings, callsign: &str, grid: &str) {
        let Ok(mut g) = self.inner.lock() else { return };
        let on = cfg.enabled && !callsign.trim().is_empty() && grid.trim().len() >= 4;
        if !on && g.on {
            g.reporter = Reporter::new(now_s(), random());
        }
        g.on = on;
        g.rx.callsign = callsign.trim().to_ascii_uppercase();
        g.rx.locator = grid.trim().to_string();
    }

    /// The radio's dial frequency, Hz (0 = unknown).
    pub fn set_dial(&self, hz: u64) {
        if let Ok(mut g) = self.inner.lock() {
            g.dial_hz = hz;
        }
    }

    pub fn add(&self, start_ms: i64, decodes: &[DecodeOut], mode: Mode) {
        let Ok(mut g) = self.inner.lock() else { return };
        if !g.on {
            return;
        }
        let own = g.rx.callsign.clone();
        for s in spots(start_ms, decodes, mode, g.dial_hz, &own) {
            g.reporter.add(s, now_s());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(message: &str, freq: f32, snr: i32) -> DecodeOut {
        DecodeOut {
            snr,
            dt: 0.1,
            freq,
            message: message.into(),
            country: None,
            flag: None,
        }
    }

    #[test]
    fn spots_carry_the_real_frequency_grid_and_slot_time() {
        let s = spots(
            1_700_000_015_000,
            &[d("CQ K1ABC FN42", 1234.4, -12)],
            Mode::Ft8,
            14_074_000,
            "PY4KS",
        );
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].callsign, "K1ABC");
        assert_eq!(s[0].freq_hz, 14_075_234);
        assert_eq!(s[0].snr, -12);
        assert_eq!(s[0].mode, "FT8");
        assert_eq!(s[0].locator, "FN42");
        assert_eq!(s[0].time_s, 1_700_000_015);
    }

    #[test]
    fn our_own_transmissions_and_free_text_are_not_spots() {
        let s = spots(
            0,
            &[
                d("CQ PY4KS GH80", 1000.0, 0),
                d("TNX FER QSO", 900.0, 0),
                d("PY4KS K1ABC -10", 800.0, 0),
            ],
            Mode::Ft4,
            14_080_000,
            "py4ks",
        );
        assert_eq!(
            s.iter().map(|s| s.callsign.as_str()).collect::<Vec<_>>(),
            ["K1ABC"]
        );
        assert_eq!(s[0].mode, "FT4");
    }

    #[test]
    fn no_dial_no_spots() {
        assert!(spots(0, &[d("CQ K1ABC FN42", 1000.0, 0)], Mode::Ft8, 0, "PY4KS").is_empty());
    }

    #[test]
    fn reporting_is_on_by_default() {
        assert!(PskSettings::default().enabled);
        let cfg: PskSettings = serde_json::from_str("{}").unwrap();
        assert!(cfg.enabled);
    }
}
