//! Sharing with other programs (GridTracker, CQRLOG, JTAlert, loggers)
//! through the WSJT-X UDP protocol: openft sends the same datagrams to every
//! program on the list, each listening on its own port, so they no longer
//! fight over port 2237.
//!
//! Programs answer on the same socket. "Stop transmitting" is always obeyed;
//! "answer this station" starts a transmission, so it is passed on only when
//! the user allowed it. Datagrams from addresses not on the list are ignored.

use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use openft_wsjtx::{decode, encode, Message};
use serde::{Deserialize, Serialize};

/// The name openft gives itself in the protocol.
pub const ID: &str = "openft";
/// WSJT-X sends a heartbeat every 15 s.
const HEARTBEAT: Duration = Duration::from_secs(15);

/// A program openft sends to.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Target {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub on: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ShareSettings {
    pub targets: Vec<Target>,
    /// Let those programs start a contact (WSJT-X's "Accept UDP requests").
    pub accept_replies: bool,
}

/// What a program asked for, passed on to the screen.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Request {
    /// Answer this decode, as if it was double-clicked.
    Reply {
        from: String,
        /// Slot of the decode, ms since UTC midnight (its parity matters).
        time_ms: u32,
        message: String,
        snr: i32,
        dt: f64,
        df: u32,
    },
    /// Stop transmitting now.
    Halt { from: String },
}

pub struct Share {
    sock: UdpSocket,
    to: Arc<Mutex<Vec<SocketAddr>>>,
    accept: Arc<AtomicBool>,
    /// Own call: what we send is heard back while transmitting; never share it.
    own: Mutex<String>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Share {
    /// Opens the socket and starts listening for requests and sending
    /// heartbeats. Sends nothing until [`Share::configure`] names programs.
    pub fn start(emit: Arc<dyn Fn(Request) + Send + Sync>) -> std::io::Result<Share> {
        let sock = UdpSocket::bind("0.0.0.0:0")?;
        sock.set_read_timeout(Some(Duration::from_millis(250)))?;
        let to: Arc<Mutex<Vec<SocketAddr>>> = Arc::default();
        let accept = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let (s, t, a, st) = (sock.try_clone()?, to.clone(), accept.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut beat = Instant::now() - HEARTBEAT;
            while !st.load(Ordering::Relaxed) {
                if beat.elapsed() >= HEARTBEAT {
                    beat = Instant::now();
                    send_to(&s, &lock(&t), &heartbeat());
                }
                let Ok((n, from)) = s.recv_from(&mut buf) else {
                    continue;
                };
                // only programs on the list may ask anything
                if !lock(&t).iter().any(|x| x.ip() == from.ip()) {
                    continue;
                }
                if let Some(r) = request(&buf[..n], a.load(Ordering::Relaxed)) {
                    emit(r);
                }
            }
        });
        Ok(Share {
            sock,
            to,
            accept,
            own: Mutex::default(),
            stop,
            thread: Some(thread),
        })
    }

    /// Sends to the programs that are on; a host that does not resolve is
    /// skipped.
    pub fn configure(&self, cfg: &ShareSettings, my_call: &str) {
        *self.own.lock().unwrap_or_else(|e| e.into_inner()) = my_call.trim().to_uppercase();
        let addrs = cfg
            .targets
            .iter()
            .filter(|t| t.on && t.port > 0)
            .filter_map(|t| {
                (t.host.as_str(), t.port)
                    .to_socket_addrs()
                    .ok()?
                    .find(SocketAddr::is_ipv4)
            })
            .collect::<Vec<_>>();
        let fresh: Vec<_> = addrs
            .iter()
            .filter(|a| !lock(&self.to).contains(a))
            .copied()
            .collect();
        *lock(&self.to) = addrs;
        self.accept.store(cfg.accept_replies, Ordering::Relaxed);
        // newcomers learn about openft right away
        send_to(&self.sock, &fresh, &heartbeat());
    }

    pub fn send(&self, msg: &Message) {
        send_to(&self.sock, &lock(&self.to), msg);
    }

    /// Sends a slot's decodes, leaving out our own transmissions.
    pub fn send_decodes(
        &self,
        start_ms: i64,
        decodes: &[crate::session::DecodeOut],
        mode: openft_core::Mode,
    ) {
        let own = self.own.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for d in decodes.iter().filter(|d| !sent_by(&d.message, &own)) {
            self.send(&Message::Decode(openft_wsjtx::Decode {
                new: true,
                time_ms: time_of_day_ms(start_ms),
                snr: d.snr,
                dt: f64::from(d.dt),
                df: d.freq.round() as u32,
                // WSJT-X's marks: "~" FT8, "+" FT4
                mode: if mode == openft_core::Mode::Ft4 {
                    "+"
                } else {
                    "~"
                }
                .into(),
                message: d.message.clone(),
                low_confidence: false,
                off_air: false,
            }));
        }
    }

    #[cfg(test)]
    fn port(&self) -> u16 {
        self.sock.local_addr().unwrap().port()
    }
}

impl Drop for Share {
    fn drop(&mut self) {
        self.send(&Message::Close);
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn lock(m: &Mutex<Vec<SocketAddr>>) -> std::sync::MutexGuard<'_, Vec<SocketAddr>> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn send_to(sock: &UdpSocket, to: &[SocketAddr], msg: &Message) {
    if to.is_empty() {
        return;
    }
    let bytes = encode(ID, msg);
    for a in to {
        // a program that is not running just misses it
        let _ = sock.send_to(&bytes, a);
    }
}

fn heartbeat() -> Message {
    Message::Heartbeat {
        max_schema: openft_wsjtx::MAX_SCHEMA,
        version: env!("CARGO_PKG_VERSION").into(),
        revision: String::new(),
    }
}

/// What a datagram asks of openft, if anything it may do.
fn request(bytes: &[u8], accept_replies: bool) -> Option<Request> {
    let (from, msg) = decode(bytes).ok()?;
    match msg {
        Message::HaltTx { .. } => Some(Request::Halt { from }),
        Message::Reply(r) if accept_replies => Some(Request::Reply {
            from,
            time_ms: r.time_ms,
            message: r.message,
            snr: r.snr,
            dt: r.dt,
            df: r.df,
        }),
        _ => None,
    }
}

/// True when `message` was sent by `call`.
fn sent_by(message: &str, call: &str) -> bool {
    !call.is_empty()
        && crate::session::sender_of(message).is_some_and(|s| s.eq_ignore_ascii_case(call))
}

/// ms since UTC midnight of a slot start.
pub fn time_of_day_ms(unix_ms: i64) -> u32 {
    unix_ms.rem_euclid(86_400_000) as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use openft_wsjtx::{Decode, Reply};

    fn program() -> (UdpSocket, Target) {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let port = sock.local_addr().unwrap().port();
        (
            sock,
            Target {
                id: port.to_string(),
                name: "test".into(),
                host: "127.0.0.1".into(),
                port,
                on: true,
            },
        )
    }

    /// The next datagram that is not a heartbeat.
    fn next(sock: &UdpSocket) -> Message {
        let mut buf = [0u8; 4096];
        loop {
            let (n, _) = sock.recv_from(&mut buf).unwrap();
            let (id, m) = decode(&buf[..n]).unwrap();
            assert_eq!(id, ID);
            if !matches!(m, Message::Heartbeat { .. }) {
                return m;
            }
        }
    }

    type Emit = Arc<dyn Fn(Request) + Send + Sync>;

    fn collect() -> (Arc<Mutex<Vec<Request>>>, Emit) {
        let got = Arc::new(Mutex::new(Vec::new()));
        let g = got.clone();
        (got, Arc::new(move |r| g.lock().unwrap().push(r)))
    }

    fn wait_for(got: &Mutex<Vec<Request>>, n: usize) -> Vec<Request> {
        for _ in 0..40 {
            if got.lock().unwrap().len() >= n {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        got.lock().unwrap().clone()
    }

    fn decode_msg() -> Message {
        Message::Decode(Decode {
            new: true,
            time_ms: 52_335_000,
            snr: -10,
            dt: 0.1,
            df: 1200,
            mode: "~".into(),
            message: "CQ K1ABC FN42".into(),
            ..Default::default()
        })
    }

    #[test]
    fn every_program_that_is_on_gets_each_message() {
        let (a, ta) = program();
        let (b, tb) = program();
        let (c, mut tc) = program();
        tc.on = false;
        let (_, emit) = collect();
        let share = Share::start(emit).unwrap();
        share.configure(
            &ShareSettings {
                targets: vec![ta, tb, tc],
                accept_replies: false,
            },
            "",
        );
        share.send(&decode_msg());
        assert_eq!(next(&a), decode_msg());
        assert_eq!(next(&b), decode_msg());
        c.set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        assert!(
            c.recv_from(&mut [0u8; 64]).is_err(),
            "the one turned off gets nothing"
        );
        drop(share);
        assert_eq!(next(&a), Message::Close, "closing says goodbye");
    }

    #[test]
    fn programs_hear_a_heartbeat_as_soon_as_they_are_added() {
        let (a, ta) = program();
        let (_, emit) = collect();
        let share = Share::start(emit).unwrap();
        share.configure(
            &ShareSettings {
                targets: vec![ta],
                accept_replies: false,
            },
            "",
        );
        let mut buf = [0u8; 256];
        let (n, _) = a.recv_from(&mut buf).unwrap();
        assert!(matches!(
            decode(&buf[..n]).unwrap().1,
            Message::Heartbeat { .. }
        ));
    }

    fn reply_bytes() -> Vec<u8> {
        encode(
            "GridTracker",
            &Message::Reply(Reply {
                time_ms: 52_335_000,
                snr: -12,
                dt: 0.2,
                df: 1500,
                mode: "~".into(),
                message: "CQ K1ABC FN42".into(),
                ..Default::default()
            }),
        )
    }

    #[test]
    fn stop_is_always_obeyed_but_answering_needs_permission() {
        let (a, ta) = program();
        let (got, emit) = collect();
        let share = Share::start(emit).unwrap();
        let to = format!("127.0.0.1:{}", share.port());
        share.configure(
            &ShareSettings {
                targets: vec![ta.clone()],
                accept_replies: false,
            },
            "",
        );
        a.send_to(&reply_bytes(), &to).unwrap();
        a.send_to(
            &encode("GridTracker", &Message::HaltTx { auto_only: false }),
            &to,
        )
        .unwrap();
        assert_eq!(
            wait_for(&got, 1),
            [Request::Halt {
                from: "GridTracker".into()
            }],
            "the reply was dropped"
        );
        share.configure(
            &ShareSettings {
                targets: vec![ta],
                accept_replies: true,
            },
            "",
        );
        a.send_to(&reply_bytes(), &to).unwrap();
        assert_eq!(
            wait_for(&got, 2)[1],
            Request::Reply {
                from: "GridTracker".into(),
                time_ms: 52_335_000,
                message: "CQ K1ABC FN42".into(),
                snr: -12,
                dt: 0.2,
                df: 1500
            }
        );
    }

    #[test]
    fn nothing_is_heard_with_no_programs_listed() {
        let (got, emit) = collect();
        let share = Share::start(emit).unwrap();
        let stranger = UdpSocket::bind("127.0.0.1:0").unwrap();
        stranger
            .send_to(
                &encode("x", &Message::HaltTx { auto_only: false }),
                format!("127.0.0.1:{}", share.port()),
            )
            .unwrap();
        std::thread::sleep(Duration::from_millis(400));
        assert!(got.lock().unwrap().is_empty());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn requests_from_other_addresses_are_ignored() {
        let (_a, ta) = program(); // listed: 127.0.0.1
        let (got, emit) = collect();
        let share = Share::start(emit).unwrap();
        share.configure(
            &ShareSettings {
                targets: vec![ta],
                accept_replies: true,
            },
            "",
        );
        let stranger = UdpSocket::bind("127.0.0.2:0").unwrap();
        stranger
            .send_to(
                &encode("x", &Message::HaltTx { auto_only: false }),
                format!("127.0.0.1:{}", share.port()),
            )
            .unwrap();
        stranger
            .send_to(&reply_bytes(), format!("127.0.0.1:{}", share.port()))
            .unwrap();
        std::thread::sleep(Duration::from_millis(400));
        assert!(got.lock().unwrap().is_empty());
    }

    #[test]
    fn our_own_transmissions_are_not_shared() {
        let (a, ta) = program();
        let (_, emit) = collect();
        let share = Share::start(emit).unwrap();
        share.configure(
            &ShareSettings {
                targets: vec![ta],
                accept_replies: false,
            },
            "py4ks",
        );
        let d = |m: &str| crate::session::DecodeOut {
            snr: -5,
            dt: 0.1,
            freq: 1500.0,
            message: m.into(),
            country: None,
            flag: None,
        };
        share.send_decodes(
            1_765_000_020_000,
            &[
                d("CQ PY4KS GH80"),
                d("K1ABC PY4KS -10"),
                d("PY4KS K1ABC R-12"),
            ],
            openft_core::Mode::Ft4,
        );
        match next(&a) {
            Message::Decode(x) => {
                assert_eq!(x.message, "PY4KS K1ABC R-12", "only what others sent");
                assert_eq!(x.mode, "+", "FT4");
            }
            m => panic!("{m:?}"),
        }
    }

    #[test]
    fn slot_time_is_ms_since_utc_midnight() {
        // 1_765_000_020 s = day 20428 + 20_820 s
        assert_eq!(time_of_day_ms(1_765_000_020_000), 20_820_000);
        assert_eq!(time_of_day_ms(86_400_000 - 1), 86_399_999);
    }
}
