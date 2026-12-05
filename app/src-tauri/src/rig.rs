//! The radio connection (CAT): keeps reading frequency and mode, and tunes
//! on request. Never transmits.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use openft_rig::{Rig, RigError, Rigctld, NET_RIGCTL};
use serde::{Deserialize, Serialize};

/// How the radio is connected. `model` 0 means no CAT.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RigSettings {
    /// Hamlib model number (see `rigctl -l`); 2 = a rigctld already running.
    pub model: u32,
    /// Serial port, or "host:port" of a running rigctld.
    pub port: String,
    pub baud: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RigEvent {
    /// What the radio is tuned to.
    State { freq_hz: u64, mode: String },
    /// The radio stopped answering (it is retried every second).
    Lost { reason: String },
}

/// How often the radio is read.
const POLL: Duration = Duration::from_secs(1);

pub struct RigConn {
    rig: Arc<Mutex<Rig>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    // dropped last: stops rigctld
    _daemon: Option<Rigctld>,
}

fn read(rig: &mut Rig) -> Result<RigEvent, RigError> {
    Ok(RigEvent::State {
        freq_hz: rig.frequency()?,
        mode: rig.mode()?,
    })
}

impl RigConn {
    /// Connects and reads the radio once; that first reading is returned
    /// and then sent again every second through `emit`.
    pub fn open(
        cfg: &RigSettings,
        emit: Arc<dyn Fn(RigEvent) + Send + Sync>,
    ) -> Result<(RigConn, RigEvent), RigError> {
        let daemon = if cfg.model == NET_RIGCTL {
            None
        } else {
            Some(Rigctld::start(cfg.model, &cfg.port, cfg.baud)?)
        };
        let addr = daemon.as_ref().map_or(cfg.port.clone(), Rigctld::addr);
        let mut rig = Rig::connect(&addr)?;
        let first = read(&mut rig)?;
        let rig = Arc::new(Mutex::new(rig));
        let stop = Arc::new(AtomicBool::new(false));
        let (r, s) = (rig.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            while !s.load(Ordering::Relaxed) {
                std::thread::sleep(POLL);
                if s.load(Ordering::Relaxed) {
                    break;
                }
                let got = {
                    let mut rig = r.lock().unwrap_or_else(|e| e.into_inner());
                    let got = read(&mut rig);
                    // a closed connection is reopened on the next round
                    if got.is_err() {
                        if let Ok(fresh) = Rig::connect(&addr) {
                            *rig = fresh;
                        }
                    }
                    got
                };
                emit(got.unwrap_or_else(|e| RigEvent::Lost {
                    reason: e.to_string(),
                }));
            }
        });
        Ok((
            RigConn {
                rig,
                stop,
                thread: Some(thread),
                _daemon: daemon,
            },
            first,
        ))
    }

    /// Tunes the radio to `hz`.
    pub fn set_frequency(&self, hz: u64) -> Result<(), RigError> {
        self.rig
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .set_frequency(hz)
    }
}

impl Drop for RigConn {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    /// A running "rigctld" (model 2): answers f, m and F.
    fn fake_rigctld() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        std::thread::spawn(move || {
            let mut freq = 21_074_000u64;
            for s in listener.incoming().flatten() {
                let mut w = s.try_clone().unwrap();
                for line in BufReader::new(s).lines().map_while(Result::ok) {
                    let a = match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                        ["f"] => format!("{freq}\n"),
                        ["m"] => "PKTUSB\n3000\n".into(),
                        ["F", hz] => {
                            freq = hz.parse().unwrap();
                            "RPRT 0\n".into()
                        }
                        _ => "RPRT -11\n".into(),
                    };
                    if w.write_all(a.as_bytes()).is_err() {
                        break;
                    }
                }
            }
        });
        addr
    }

    #[test]
    fn reads_now_then_every_second_and_tunes() {
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port: fake_rigctld(),
            baud: 0,
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let (conn, first) =
            RigConn::open(&cfg, Arc::new(move |e| sink.lock().unwrap().push(e))).unwrap();
        assert_eq!(
            first,
            RigEvent::State {
                freq_hz: 21_074_000,
                mode: "PKTUSB".into()
            }
        );
        conn.set_frequency(7_074_000).unwrap();
        std::thread::sleep(Duration::from_millis(1300));
        drop(conn);
        let events = events.lock().unwrap();
        assert!(
            events.contains(&RigEvent::State {
                freq_hz: 7_074_000,
                mode: "PKTUSB".into()
            }),
            "{events:?}"
        );
    }
}
