//! Transmit control: plays the current message in every slot of the chosen
//! period (even or odd) until halted, with a watchdog.
//!
//! Nothing transmits unless [`Tx::start`] was called by a user action.
//! Auto-sequencing only changes the message ([`Tx::update`]); it never
//! starts a transmission and never resets the watchdog.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use openft_audio::Playback;
use openft_core::Mode;
use serde::Serialize;

/// FT8 slot length in seconds.
const SLOT_S: f64 = 15.0;
/// Transmissions start this far into the slot (DT 0).
const TX_START_S: f64 = 0.5;
/// The clip is queued this long before it starts, after the last decode.
const QUEUE_AHEAD_S: f64 = 0.4;
/// Stop after this long without a user action, like WSJT-X's Tx watchdog.
pub const WATCHDOG_S: f64 = 6.0 * 60.0;

/// Where transmit audio goes. Implemented by the sound card and by tests.
pub trait Output: Send + Sync + 'static {
    fn rate(&self) -> u32;
    fn play(&self, clip: Vec<f32>, start_at: f64);
    fn stop(&self);
}

impl Output for Playback {
    fn rate(&self) -> u32 {
        Playback::rate(self)
    }
    fn play(&self, clip: Vec<f32>, start_at: f64) {
        Playback::play(self, clip, start_at)
    }
    fn stop(&self) {
        Playback::stop(self)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TxEvent {
    /// A transmission was queued for the slot starting at `slot_ms`.
    Queued { message: String, slot_ms: i64 },
    /// The radio is on the air with `message`.
    OnAir { message: String, slot_ms: i64 },
    /// The transmission ended (or was halted).
    Off,
    /// Transmitting stopped; `reason` says why in plain words.
    Halted { reason: String },
}

#[derive(Debug, Clone)]
struct Request {
    message: String,
    freq_hz: f32,
    even: bool,
}

#[derive(Debug, Default)]
struct State {
    request: Option<Request>,
    last_user_s: f64,
    /// Slot start (ms) and message of what is queued or playing.
    queued: Option<(i64, String)>,
    on_air: bool,
}

/// Seconds since the Unix epoch.
pub fn now_s() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

/// Start (s) of the next slot of the given parity that starts after `now`.
fn next_slot(now: f64, even: bool) -> f64 {
    let mut k = (now / SLOT_S).floor() as i64 + 1;
    if (k % 2 == 0) != even {
        k += 1;
    }
    k as f64 * SLOT_S
}

pub struct Tx {
    state: Arc<Mutex<State>>,
    output: Arc<dyn Output>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Tx {
    pub fn new(output: Arc<dyn Output>, emit: Arc<dyn Fn(TxEvent) + Send + Sync>) -> Tx {
        let state = Arc::new(Mutex::new(State::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let (s, o, st) = (state.clone(), output.clone(), stop.clone());
        let thread = std::thread::spawn(move || {
            while !st.load(Ordering::Relaxed) {
                tick(
                    &mut s.lock().unwrap_or_else(|e| e.into_inner()),
                    now_s(),
                    &*o,
                    &*emit,
                );
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        Tx {
            state,
            output,
            stop,
            thread: Some(thread),
        }
    }

    /// User action: transmit `message` from the next slot of the chosen period.
    pub fn start(&self, message: &str, freq_hz: f32, even: bool) {
        let mut s = self.lock();
        s.request = Some(Request {
            message: message.to_string(),
            freq_hz,
            even,
        });
        s.last_user_s = now_s();
    }

    /// Auto-sequence: change the message for the next slots. Does nothing when
    /// not transmitting, and does not count as a user action.
    pub fn update(&self, message: &str) {
        if let Some(r) = self.lock().request.as_mut() {
            r.message = message.to_string();
        }
    }

    /// Stops transmitting now.
    pub fn halt(&self) {
        let mut s = self.lock();
        s.request = None;
        self.output.stop();
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

impl Drop for Tx {
    fn drop(&mut self) {
        self.halt();
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn tick(s: &mut State, now: f64, out: &dyn Output, emit: &dyn Fn(TxEvent)) {
    if s.request.is_some() && now - s.last_user_s > WATCHDOG_S {
        s.request = None;
        out.stop();
        emit(TxEvent::Halted {
            reason: "Parei de transmitir: 6 minutos sem você mexer no openft".into(),
        });
    }

    // what is queued or on the air
    if let Some((slot_ms, msg)) = s.queued.clone() {
        let start = slot_ms as f64 / 1000.0 + TX_START_S;
        let end = start + f64::from(Mode::Ft8.min_signal_seconds()).max(12.64);
        if s.request.is_none() || now >= end {
            if s.request.is_none() {
                out.stop();
            }
            s.queued = None;
            if s.on_air {
                s.on_air = false;
                emit(TxEvent::Off);
            }
        } else if !s.on_air && now >= start {
            s.on_air = true;
            emit(TxEvent::OnAir {
                message: msg,
                slot_ms,
            });
        }
    }

    let Some(r) = s.request.clone() else { return };
    let slot = next_slot(now - TX_START_S, r.even); // the slot we can still prepare
    let slot_ms = (slot * 1000.0).round() as i64;
    let ready = now >= slot + TX_START_S - QUEUE_AHEAD_S - 1.0;
    let changed = s
        .queued
        .as_ref()
        .is_some_and(|(ms, m)| *ms == slot_ms && *m != r.message && now < slot + TX_START_S);
    let fresh = s.queued.as_ref().is_none_or(|(ms, _)| *ms != slot_ms);
    if ready && (fresh || changed) && (fresh && !s.on_air || changed) {
        match openft_decoder_ft8lib::encode(Mode::Ft8, &r.message, r.freq_hz, out.rate()) {
            Ok(clip) => {
                out.play(clip, slot + TX_START_S);
                s.queued = Some((slot_ms, r.message.clone()));
                emit(TxEvent::Queued {
                    message: r.message,
                    slot_ms,
                });
            }
            Err(e) => {
                s.request = None;
                emit(TxEvent::Halted {
                    reason: format!("Não consegui montar a mensagem: {e}"),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// True when the slot starting at `start_ms` is even (second 00 or 30).
    fn is_even_slot(start_ms: i64) -> bool {
        (start_ms / 15_000) % 2 == 0
    }

    #[derive(Default)]
    struct Fake {
        played: Mutex<Vec<(usize, f64)>>,
        stops: Mutex<usize>,
    }
    impl Output for Fake {
        fn rate(&self) -> u32 {
            12_000
        }
        fn play(&self, clip: Vec<f32>, start_at: f64) {
            self.played.lock().unwrap().push((clip.len(), start_at));
        }
        fn stop(&self) {
            *self.stops.lock().unwrap() += 1;
        }
    }

    /// Start of an even slot (1_765_000_020 / 15 = 117_666_668).
    /// Start of an even slot (1_765_000_020 / 15 = 117_666_668).
    const T0: f64 = 1_765_000_020.0;

    fn run(s: &mut State, out: &Fake, from: f64, to: f64) -> Vec<TxEvent> {
        let events = Mutex::new(Vec::new());
        let mut t = from;
        while t < to {
            tick(s, t, out, &|e| events.lock().unwrap().push(e));
            t += 0.05;
        }
        events.into_inner().unwrap()
    }

    fn request(s: &mut State, msg: &str, even: bool, at: f64) {
        s.request = Some(Request {
            message: msg.into(),
            freq_hz: 1500.0,
            even,
        });
        s.last_user_s = at;
    }

    #[test]
    fn plays_in_next_slot_of_the_chosen_parity() {
        for even in [true, false] {
            let (mut s, out) = (State::default(), Fake::default());
            request(&mut s, "CQ PY4KS GH80", even, T0);
            let ev = run(&mut s, &out, T0, T0 + 31.0);
            let played = out.played.lock().unwrap().clone();
            let (len, start) = played[0];
            assert_eq!(len, 151_680, "12.64 s at 12 kHz");
            assert_eq!((start - TX_START_S) % SLOT_S, 0.0);
            assert_eq!(is_even_slot(((start - TX_START_S) * 1000.0) as i64), even);
            assert!(start > T0 && start < T0 + 31.0);
            assert!(ev.iter().any(
                |e| matches!(e, TxEvent::OnAir { message, .. } if message == "CQ PY4KS GH80")
            ));
        }
    }

    #[test]
    fn repeats_every_other_slot_until_halted() {
        let (mut s, out) = (State::default(), Fake::default());
        request(&mut s, "CQ PY4KS GH80", true, T0);
        run(&mut s, &out, T0, T0 + 61.0);
        assert_eq!(
            out.played.lock().unwrap().len(),
            3,
            "even slots at T0, +30 and +60 s"
        );
        s.request = None;
        let ev = run(&mut s, &out, T0 + 61.0, T0 + 120.0);
        assert_eq!(out.played.lock().unwrap().len(), 3, "nothing after halt");
        assert!(ev.iter().all(|e| !matches!(e, TxEvent::Queued { .. })));
    }

    #[test]
    fn auto_sequence_changes_message_before_start() {
        let (mut s, out) = (State::default(), Fake::default());
        request(&mut s, "K1ABC PY4KS GH80", true, T0);
        let start = next_slot(T0, true);
        run(&mut s, &out, T0, start - 0.2);
        s.request.as_mut().unwrap().message = "K1ABC PY4KS R-10".into();
        let ev = run(&mut s, &out, start - 0.2, start + 1.0);
        assert!(
            ev.iter().any(
                |e| matches!(e, TxEvent::OnAir { message, .. } if message == "K1ABC PY4KS R-10")
            ),
            "{ev:?}"
        );
    }

    #[test]
    fn watchdog_stops_after_six_minutes_without_user() {
        let (mut s, out) = (State::default(), Fake::default());
        request(&mut s, "CQ PY4KS GH80", true, T0);
        let ev = run(&mut s, &out, T0, T0 + WATCHDOG_S + 1.0);
        assert!(ev.iter().any(|e| matches!(e, TxEvent::Halted { .. })));
        assert!(s.request.is_none());
        assert!(*out.stops.lock().unwrap() >= 1);
        let n = out.played.lock().unwrap().len();
        run(&mut s, &out, T0 + WATCHDOG_S + 1.0, T0 + WATCHDOG_S + 60.0);
        assert_eq!(out.played.lock().unwrap().len(), n);
    }

    #[test]
    fn nothing_plays_without_a_request() {
        let (mut s, out) = (State::default(), Fake::default());
        run(&mut s, &out, T0, T0 + 120.0);
        assert!(out.played.lock().unwrap().is_empty());
    }
}
