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
    /// While transmitting: what the radio itself reports. `None`: it can't tell.
    Meters {
        ptt: Option<bool>,
        power_w: Option<f32>,
        swr: Option<f32>,
        /// 0–1.
        alc: Option<f32>,
    },
}

/// How often the radio is read.
const POLL: Duration = Duration::from_secs(1);
/// How often its meters are read while transmitting.
const METERS: Duration = Duration::from_millis(300);

pub struct RigConn {
    rig: Arc<Mutex<Rig>>,
    /// A connection of its own for PTT, so unkeying never waits for a reading.
    ptt: Option<Arc<CatPtt>>,
    /// Transmitting: the meters are read too.
    #[cfg_attr(not(test), allow(dead_code))] // set by the transmitter through the shared flag
    watching: Arc<AtomicBool>,
    /// The power before a low-power tune, put back once off the air.
    restore: Arc<Mutex<Option<f32>>>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    // dropped last: stops rigctld
    _daemon: Option<Rigctld>,
}

/// Power, SWR and ALC as the radio reports them; a reading it refuses is
/// remembered, so it isn't asked again on this connection.
fn meters(rig: &mut Rig, refused: &mut Vec<&'static str>) -> Result<RigEvent, RigError> {
    let mut get = |name: &'static str| -> Result<Option<f32>, RigError> {
        if refused.contains(&name) {
            return Ok(None);
        }
        let v = rig.level(name)?;
        if v.is_none() {
            refused.push(name);
        }
        Ok(v)
    };
    let power_w = get("RFPOWER_METER_WATTS")?;
    let swr = get("SWR")?;
    let alc = get("ALC")?;
    let ptt = rig.ptt()?;
    Ok(RigEvent::Meters {
        ptt,
        power_w,
        swr,
        alc,
    })
}

fn read(rig: &mut Rig) -> Result<RigEvent, RigError> {
    Ok(RigEvent::State {
        freq_hz: rig.frequency()?,
        mode: rig.mode()?,
    })
}

/// What [`RigConn::check`] read: the frequency and mode, whether the radio
/// is keyed (None: it doesn't say), and its power (0–1, None: it doesn't say).
pub type Check = (
    Result<RigEvent, RigError>,
    Result<Option<bool>, RigError>,
    Option<f32>,
);

impl RigConn {
    /// Connects and reads the radio once; that first reading is returned
    /// and then sent again every second through `emit`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn open(
        cfg: &RigSettings,
        emit: Arc<dyn Fn(RigEvent) + Send + Sync>,
    ) -> Result<(RigConn, RigEvent), RigError> {
        Self::open_watched(cfg, emit, Arc::default())
    }

    /// Same; the meters are read while `watching` is set (on the air).
    pub fn open_watched(
        cfg: &RigSettings,
        emit: Arc<dyn Fn(RigEvent) + Send + Sync>,
        watching: Arc<AtomicBool>,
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
        let restore: Arc<Mutex<Option<f32>>> = Arc::default();
        let (r, s, w, back) = (rig.clone(), stop.clone(), watching.clone(), restore.clone());
        let thread = std::thread::spawn(move || {
            let mut refused = Vec::new();
            // off the air again: the power the operator had comes back
            let put_back = |rig: &Mutex<Rig>| {
                let mut saved = back.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(p) = *saved {
                    let done = rig
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .set_level("RFPOWER", p);
                    if done.is_ok() {
                        crate::applog::line("rig", &format!("power back to {:.0}%", p * 100.0));
                        *saved = None;
                    }
                }
            };
            let mut last_read = std::time::Instant::now();
            while !s.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
                if s.load(Ordering::Relaxed) {
                    break;
                }
                if !w.load(Ordering::Relaxed) {
                    put_back(&r);
                }
                if w.load(Ordering::Relaxed) {
                    let got = meters(
                        &mut r.lock().unwrap_or_else(|e| e.into_inner()),
                        &mut refused,
                    );
                    if let Ok(m) = got {
                        emit(m);
                    }
                    std::thread::sleep(METERS);
                }
                if last_read.elapsed() < POLL {
                    continue;
                }
                last_read = std::time::Instant::now();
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
                watching,
                restore,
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

    /// While transmitting, read the radio's meters (power, SWR, ALC, PTT) too.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn watch(&self, on: bool) {
        self.watching.store(on, Ordering::Relaxed);
    }

    /// What the radio says before transmitting, without transmitting: its
    /// frequency and mode, whether it is keyed now, and its power (0–1).
    pub fn check(&self) -> Check {
        let mut rig = self.rig.lock().unwrap_or_else(|e| e.into_inner());
        let state = read(&mut rig);
        let ptt = rig.ptt();
        let power = rig.level("RFPOWER").ok().flatten();
        (state, ptt, power)
    }

    /// Lowers the power to `fraction` (0–1 of the radio's maximum) for a tune;
    /// the old power comes back by itself once off the air. Ok(false): the
    /// radio doesn't let openft read or set its power.
    pub fn lower_power(&self, fraction: f32) -> Result<bool, RigError> {
        let mut rig = self.rig.lock().unwrap_or_else(|e| e.into_inner());
        let Some(now) = rig.level("RFPOWER")? else {
            return Ok(false);
        };
        let mut saved = self.restore.lock().unwrap_or_else(|e| e.into_inner());
        // a second tune keeps the power from before the first
        if saved.is_none() {
            *saved = Some(now);
        }
        match rig.set_level("RFPOWER", fraction) {
            Ok(()) => Ok(true),
            Err(RigError::Refused(_)) => {
                *saved = None;
                Ok(false)
            }
            Err(e) => Err(e),
        }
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
        let t0 = std::time::Instant::now();
        let r = self.key_once(on);
        crate::applog::line(
            "ptt",
            &format!(
                "{} {} in {} ms",
                if on { "T 1" } else { "T 0" },
                match &r {
                    Ok(()) => "ok".to_string(),
                    Err(e) => format!("FAILED ({e})"),
                },
                t0.elapsed().as_millis()
            ),
        );
        r
    }

    fn unkey_now(&self) -> Result<(), String> {
        let t0 = std::time::Instant::now();
        let r = self.unkey_confirmed();
        crate::applog::line(
            "ptt",
            &format!(
                "stop: {} in {} ms",
                match &r {
                    Ok(()) => "off".to_string(),
                    Err(e) => format!("NOT CONFIRMED ({e})"),
                },
                t0.elapsed().as_millis()
            ),
        );
        r
    }
}

impl CatPtt {
    fn key_once(&self, on: bool) -> Result<(), String> {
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

    fn unkey_confirmed(&self) -> Result<(), String> {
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
        // a tune cut short by switching radios: its power comes back too
        if let Some(p) = *self.restore.lock().unwrap_or_else(|e| e.into_inner()) {
            let _ = self
                .rig
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .set_level("RFPOWER", p);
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
        let power = Arc::new(Mutex::new(String::from("1.000")));
        let att = Arc::new(Mutex::new(String::from("0")));
        let log = seen.clone();
        std::thread::spawn(move || {
            // one thread per client, like rigctld
            for s in listener.incoming().flatten() {
                let (freq, log, ptt, power, att) = (
                    freq.clone(),
                    log.clone(),
                    ptt.clone(),
                    power.clone(),
                    att.clone(),
                );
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
                            ["l", "RFPOWER_METER_WATTS"] => "48.000000\n".into(),
                            ["l", "SWR"] => "1.200000\n".into(),
                            ["l", "RFPOWER"] => format!("{}\n", power.lock().unwrap()),
                            ["l", "ATT"] => format!("{}\n", att.lock().unwrap()),
                            ["L", "ATT", v] => {
                                log.lock().unwrap().push(line.clone());
                                *att.lock().unwrap() = v.to_string();
                                "RPRT 0\n".into()
                            }
                            ["L", "RFPOWER", v] => {
                                log.lock().unwrap().push(line.clone());
                                *power.lock().unwrap() = v.to_string();
                                "RPRT 0\n".into()
                            }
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
    fn while_watched_the_meters_are_read_and_unknown_ones_are_none() {
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port: fake_rigctld(),
            baud: 0,
            ptt: Ptt::Vox,
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let (conn, _) =
            RigConn::open(&cfg, Arc::new(move |e| sink.lock().unwrap().push(e))).unwrap();
        conn.watch(true);
        std::thread::sleep(Duration::from_millis(700));
        conn.watch(false);
        let meters = RigEvent::Meters {
            ptt: Some(false),
            power_w: Some(48.0),
            swr: Some(1.2),
            alc: None,
        };
        assert!(
            events.lock().unwrap().contains(&meters),
            "{:?}",
            events.lock().unwrap()
        );
    }

    #[test]
    fn low_power_holds_while_on_the_air_and_the_old_power_comes_back_after() {
        let (port, seen) = fake_rigctld_seen();
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port,
            baud: 0,
            ptt: Ptt::Vox,
        };
        let on_air = Arc::new(AtomicBool::new(true));
        let (conn, _) = RigConn::open_watched(&cfg, Arc::new(|_| {}), on_air.clone()).unwrap();
        assert!(
            conn.lower_power(0.1).unwrap(),
            "the radio lets openft set the power"
        );
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(
            *seen.lock().unwrap(),
            ["L RFPOWER 0.100"],
            "low while on the air"
        );
        on_air.store(false, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(
            *seen.lock().unwrap(),
            ["L RFPOWER 0.100", "L RFPOWER 1.000"],
            "back to the old power once off the air"
        );
    }

    #[test]
    fn the_attenuator_is_put_back_even_when_measuring_fails() {
        let (addr, seen) = fake_rigctld_seen();
        let mut rig = Rig::connect(&addr).unwrap();
        let r: Result<(), String> =
            crate::detect::with_attenuator(&mut rig, || Err("the sound card went away".into()));
        assert_eq!(r, Err("the sound card went away".into()));
        assert_eq!(
            *seen.lock().unwrap(),
            vec!["L ATT 20.000".to_string(), "L ATT 0.000".to_string()]
        );
    }

    #[test]
    fn checking_reads_the_radio_without_keying_it() {
        let (port, seen) = fake_rigctld_seen();
        let cfg = RigSettings {
            model: NET_RIGCTL,
            port,
            baud: 0,
            ptt: Ptt::Cat,
        };
        let (conn, _) = RigConn::open(&cfg, Arc::new(|_| {})).unwrap();
        let (state, ptt, power) = conn.check();
        assert!(matches!(state, Ok(RigEvent::State { .. })));
        assert_eq!(ptt.unwrap(), Some(false));
        assert_eq!(power, Some(1.0));
        assert!(seen.lock().unwrap().is_empty(), "no T or L command sent");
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

    /// The whole transmit chain against Hamlib's own dummy radio (model 1), when
    /// rigctld is installed (CI installs it): key, the radio confirms, Stop
    /// unkeys and confirms, and the meters can be read on the air.
    #[test]
    fn hamlib_dummy_radio_keys_confirms_and_stops() {
        if std::process::Command::new("rigctld")
            .arg("--version")
            .output()
            .is_err()
        {
            eprintln!("rigctld not installed: skipped");
            return;
        }
        let cfg = RigSettings {
            model: 1,
            port: String::new(),
            baud: 0,
            ptt: Ptt::Cat,
        };
        let on_air = Arc::new(AtomicBool::new(false));
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let (conn, first) = RigConn::open_watched(
            &cfg,
            Arc::new(move |e| sink.lock().unwrap().push(e)),
            on_air.clone(),
        )
        .expect("the dummy radio answers");
        assert!(matches!(first, RigEvent::State { .. }), "{first:?}");
        let key = conn.keyer().expect("a CAT keyer");
        key.key(true).expect("keyed");
        on_air.store(true, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(800));
        let keyed = events.lock().unwrap().iter().any(|e| {
            matches!(
                e,
                RigEvent::Meters {
                    ptt: Some(true),
                    ..
                }
            )
        });
        assert!(keyed, "the radio reports TX: {:?}", events.lock().unwrap());
        key.unkey_now().expect("Stop unkeys and the radio confirms");
        on_air.store(false, Ordering::Relaxed);
        drop(conn);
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
