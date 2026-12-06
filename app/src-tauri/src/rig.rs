//! The radio connection (CAT): keeps reading frequency and mode, and tunes
//! on request. When the radio is set to key through CAT, it also hands the
//! transmit engine a [`Keyer`]; nothing else here ever transmits.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use openft_rig::{Rig, RigError, Rigctld, NET_RIGCTL};
use serde::{Deserialize, Serialize};

use crate::tx::Keyer;

/// How the radio is put on the air.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ptt {
    /// The radio keys itself when it hears audio.
    #[default]
    Vox,
    /// openft keys it through CAT.
    Cat,
}

/// How the radio is connected. `model` 0 means no CAT.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RigSettings {
    /// Hamlib model number (see `rigctl -l`); 2 = a rigctld already running.
    pub model: u32,
    /// Serial port, or "host:port" of a running rigctld.
    pub port: String,
    pub baud: u32,
    pub ptt: Ptt,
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
    /// A connection of its own for PTT, so unkeying never waits for a reading.
    ptt: Option<Arc<CatPtt>>,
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
        let ptt = match cfg.ptt {
            Ptt::Cat => Some(Arc::new(CatPtt {
                addr: addr.clone(),
                rig: Mutex::new(Some(Rig::connect(&addr)?)),
                stop: Mutex::new(Some(Rig::connect(&addr)?)),
            })),
            Ptt::Vox => None,
        };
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
                ptt,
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

    /// What keys the radio, when it is set to key through CAT.
    pub fn keyer(&self) -> Option<Arc<dyn Keyer>> {
        self.ptt.clone().map(|p| p as Arc<dyn Keyer>)
    }
}

/// Keys the radio through CAT ("T 1" / "T 0").
struct CatPtt {
    addr: String,
    /// None after a failure, until it reconnects.
    rig: Mutex<Option<Rig>>,
    /// Stop's own connection, so it never queues behind a key command.
    stop: Mutex<Option<Rig>>,
}

/// Stop tries this many times, each on a fresh connection after a failure.
const STOP_TRIES: usize = 3;

impl Keyer for CatPtt {
    fn key(&self, on: bool) -> Result<(), String> {
        let mut rig = self.rig.lock().unwrap_or_else(|e| e.into_inner());
        let first = match rig.as_mut() {
            Some(r) => r.set_ptt(on),
            None => Err(RigError::NoAnswer("not connected".into())),
        };
        let Err(e) = first else { return Ok(()) };
        // a late answer would be taken for the next command's: start over
        *rig = Rig::connect(&self.addr).ok();
        if on {
            return Err(e.to_string());
        }
        // unkeying is retried at once on the fresh connection
        match rig.as_mut() {
            Some(r) => r.set_ptt(false).map_err(|e| e.to_string()),
            None => Err(e.to_string()),
        }
    }

    fn unkey_now(&self) -> Result<(), String> {
        let mut conn = self.stop.lock().unwrap_or_else(|e| e.into_inner());
        let mut last = String::new();
        for _ in 0..STOP_TRIES {
            if conn.is_none() {
                *conn = Rig::connect(&self.addr).ok();
            }
            let Some(r) = conn.as_mut() else {
                last = format!("no connection to rigctld at {}", self.addr);
                continue;
            };
            let off = r.set_ptt(false).and_then(|()| r.ptt());
            match off {
                // off, or a radio that can't tell
                Ok(Some(false) | None) => return Ok(()),
                Ok(Some(true)) => last = "the radio still reports transmitting".into(),
                Err(e) => last = e.to_string(),
            }
            *conn = None;
        }
        Err(last)
    }
}

impl Drop for RigConn {
    fn drop(&mut self) {
        // never leave the radio on the air when the connection goes away
        if let Some(p) = &self.ptt {
            let _ = p.unkey_now();
        }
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

    /// A running "rigctld" (model 2): answers f, m, F and T.
    fn fake_rigctld() -> String {
        fake_rigctld_seen().0
    }

    /// Same, and records the PTT commands it got from every connection.
    fn fake_rigctld_seen() -> (String, Arc<Mutex<Vec<String>>>) {
        fake_rigctld_with(OnKey::Answer)
    }

    /// What the fake does with "T 1" once it has keyed.
    #[derive(Clone, Copy, PartialEq)]
    enum OnKey {
        Answer,
        /// Closes the connection without an answer (the answer was lost).
        Drop,
        /// Never answers on that connection (the radio is slow to respond).
        Hang,
    }

    fn fake_rigctld_with(on_key: OnKey) -> (String, Arc<Mutex<Vec<String>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let freq = Arc::new(Mutex::new(21_074_000u64));
        let ptt = Arc::new(AtomicBool::new(false));
        let log = seen.clone();
        std::thread::spawn(move || {
            // one thread per client, like rigctld
            for s in listener.incoming().flatten() {
                let (freq, log, ptt) = (freq.clone(), log.clone(), ptt.clone());
                std::thread::spawn(move || {
                    let mut w = s.try_clone().unwrap();
                    for line in BufReader::new(s).lines().map_while(Result::ok) {
                        let a = match line.split_whitespace().collect::<Vec<_>>().as_slice() {
                            ["f"] => format!("{}\n", freq.lock().unwrap()),
                            ["m"] => "PKTUSB\n3000\n".into(),
                            ["F", hz] => {
                                *freq.lock().unwrap() = hz.parse().unwrap();
                                "RPRT 0\n".into()
                            }
                            ["T", on @ ("0" | "1")] => {
                                log.lock().unwrap().push(line.clone());
                                ptt.store(*on == "1", Ordering::SeqCst);
                                match (on_key, *on) {
                                    (OnKey::Drop, "1") => break,
                                    (OnKey::Hang, "1") => {
                                        std::thread::sleep(Duration::from_secs(10));
                                        break;
                                    }
                                    _ => "RPRT 0\n".into(),
                                }
                            }
                            ["t"] => format!("{}\n", u8::from(ptt.load(Ordering::SeqCst))),
                            _ => "RPRT -11\n".into(),
                        };
                        if w.write_all(a.as_bytes()).is_err() {
                            break;
                        }
                    }
                });
            }
        });
        (addr, seen)
    }

    #[test]
    fn reads_now_then_every_second_and_tunes() {
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port: fake_rigctld(),
            baud: 0,
            ptt: Ptt::Vox,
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

    #[test]
    fn radios_saved_before_ptt_existed_stay_on_vox() {
        let old: RigSettings =
            serde_json::from_str(r#"{"model":3088,"port":"/dev/ttyUSB0","baud":19200}"#).unwrap();
        assert_eq!(old.ptt, Ptt::Vox);
    }

    #[test]
    fn vox_radios_have_no_keyer() {
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port: fake_rigctld(),
            baud: 0,
            ptt: Ptt::Vox,
        };
        let (conn, _) = RigConn::open(&cfg, Arc::new(|_| {})).unwrap();
        assert!(conn.keyer().is_none());
    }

    #[test]
    fn after_a_lost_answer_unkeying_goes_through_a_fresh_connection() {
        let (port, seen) = fake_rigctld_with(OnKey::Drop);
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port,
            baud: 0,
            ptt: Ptt::Cat,
        };
        let (conn, _) = RigConn::open(&cfg, Arc::new(|_| {})).unwrap();
        let key = conn.keyer().expect("a CAT keyer");
        assert!(key.key(true).is_err(), "no answer to T 1");
        key.key(false).expect("T 0 still gets through");
        assert_eq!(*seen.lock().unwrap(), ["T 1", "T 0"]);
    }

    #[test]
    fn stop_unkeys_at_once_while_a_key_command_hangs() {
        let (port, seen) = fake_rigctld_with(OnKey::Hang);
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port,
            baud: 0,
            ptt: Ptt::Cat,
        };
        let (conn, _) = RigConn::open(&cfg, Arc::new(|_| {})).unwrap();
        let key = conn.keyer().expect("a CAT keyer");
        let k = key.clone();
        let keying = std::thread::spawn(move || k.key(true));
        std::thread::sleep(Duration::from_millis(200));
        let t = std::time::Instant::now();
        key.unkey_now().expect("unkeyed and confirmed");
        assert!(
            t.elapsed() < Duration::from_secs(1),
            "took {:?}",
            t.elapsed()
        );
        assert_eq!(*seen.lock().unwrap(), ["T 1", "T 0"]);
        let _ = keying.join();
    }

    #[test]
    fn cat_keys_the_radio_and_closing_unkeys_it() {
        let (port, seen) = fake_rigctld_seen();
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port,
            baud: 0,
            ptt: Ptt::Cat,
        };
        let (conn, _) = RigConn::open(&cfg, Arc::new(|_| {})).unwrap();
        let key = conn.keyer().expect("a CAT keyer");
        key.key(true).unwrap();
        assert_eq!(*seen.lock().unwrap(), ["T 1"]);
        drop(conn); // e.g. switching radios while on the air
        assert_eq!(*seen.lock().unwrap(), ["T 1", "T 0"]);
    }
}
