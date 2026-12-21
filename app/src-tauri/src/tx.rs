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

/// Transmissions start this far into the slot (DT 0).
const TX_START_S: f64 = 0.5;
/// The clip is queued this long before it starts, after the last decode.
const QUEUE_AHEAD_S: f64 = 0.4;
/// The transmitter is keyed this long before the audio starts.
pub const PTT_LEAD_S: f64 = 0.2;
/// And kept keyed this long after the audio ends, so the last tone gets out.
pub const PTT_TAIL_S: f64 = 0.2;
/// Stop after this long without a user action, like WSJT-X's Tx watchdog,
/// unless the transmission was started with another limit.
pub const WATCHDOG_S: f64 = 6.0 * 60.0;
/// A tune (steady tone, to set ALC and check SWR) never lasts longer.
pub const TUNE_S: f64 = 10.0;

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

/// Keys the radio's transmitter (PTT), e.g. through CAT. Without one the
/// radio is keyed by the audio itself (VOX).
pub trait Keyer: Send + Sync + 'static {
    fn key(&self, on: bool) -> Result<(), String>;
    /// Stop: unkeys on a path of its own, never waiting for a key command in
    /// progress, and confirms with the radio when it can. Err: the radio may
    /// still be on the air.
    fn unkey_now(&self) -> Result<(), String> {
        self.key(false)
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
    /// Tuning: a steady tone until `until_ms` (or Stop).
    Tune { until_ms: i64 },
    /// The transmission ended (or was halted).
    Off,
    /// Transmitting stopped: `why` is translated on screen, `detail` is the
    /// technical cause (English, may be empty).
    Halted { why: Halt, detail: String },
}

/// Why transmitting stopped.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Halt {
    /// The radio refused the CAT command to transmit.
    KeyRefused,
    /// The radio did not leave the air through CAT (retried).
    UnkeyFailed,
    /// Six minutes without the operator touching openft.
    Watchdog,
    /// The message could not be encoded.
    BadMessage,
    /// Stop could not get the radio off the air: the operator must.
    StillOnAir,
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
    /// The watchdog of the transmission in progress, s; 0 means [`WATCHDOG_S`].
    watchdog_s: f64,
    /// Slot start (ms) and message of what is queued or playing.
    queued: Option<(i64, String)>,
    on_air: bool,
    /// FT8 or FT4: sets the slot length and the signal.
    mode: Mode,
    /// The transmitter is keyed through the [`Keyer`].
    keyed: bool,
    /// Unkeying failed and was reported; it is retried until it works.
    unkey_failed: bool,
    /// Tuning until this time (s).
    tune: Option<f64>,
}

/// Seconds since the Unix epoch.
pub fn now_s() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

/// Start (s) of the next slot of the given parity that starts after `now`.
fn next_slot(now: f64, even: bool, mode: Mode) -> f64 {
    let slot_s = f64::from(mode.slot_seconds());
    let mut k = (now / slot_s).floor() as i64 + 1;
    if (k % 2 == 0) != even {
        k += 1;
    }
    k as f64 * slot_s
}

type Emit = Arc<dyn Fn(TxEvent) + Send + Sync>;

pub struct Tx {
    state: Arc<Mutex<State>>,
    output: Arc<dyn Output>,
    keyer: Arc<Mutex<Option<Arc<dyn Keyer>>>>,
    emit: Emit,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Tx {
    pub fn new(output: Arc<dyn Output>, emit: Emit) -> Tx {
        let state = Arc::new(Mutex::new(State::default()));
        let keyer: Arc<Mutex<Option<Arc<dyn Keyer>>>> = Arc::default();
        let stop = Arc::new(AtomicBool::new(false));
        let (s, o, k, e, st) = (
            state.clone(),
            output.clone(),
            keyer.clone(),
            emit.clone(),
            stop.clone(),
        );
        let thread = std::thread::spawn(move || {
            while !st.load(Ordering::Relaxed) {
                let key = k.lock().unwrap_or_else(|e| e.into_inner()).clone();
                tick(
                    &mut s.lock().unwrap_or_else(|e| e.into_inner()),
                    now_s(),
                    &*o,
                    key.as_deref(),
                    &*e,
                );
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        Tx {
            state,
            output,
            keyer,
            emit,
            stop,
            thread: Some(thread),
        }
    }

    /// User action: a steady tone at `freq_hz` now, for [`TUNE_S`] at most.
    /// Ends any transmission first.
    pub fn tune(&self, freq_hz: f32) {
        let mut s = self.lock();
        s.request = None;
        s.queued = None;
        begin_tune(&mut s, now_s(), &*self.output, freq_hz, &*self.emit);
    }

    /// User action: transmit `message` in `mode` from the next slot of the
    /// chosen period, stopping by itself after `watchdog_s` with no other
    /// user action.
    pub fn start(&self, message: &str, freq_hz: f32, even: bool, mode: Mode, watchdog_s: f64) {
        let mut s = self.lock();
        if s.tune.take().is_some() {
            self.output.stop();
        }
        if s.mode != mode {
            // a slot of the other mode may be queued: drop it
            self.output.stop();
            s.queued = None;
            s.mode = mode;
        }
        s.request = Some(Request {
            message: message.to_string(),
            freq_hz,
            even,
        });
        s.last_user_s = now_s();
        s.watchdog_s = watchdog_s;
    }

    /// Auto-sequence: change the message for the next slots. Does nothing when
    /// not transmitting, and does not count as a user action. An empty message
    /// holds: the transmission stays armed but sends nothing, while the contact
    /// listens for the answer to its last message.
    pub fn update(&self, message: &str) {
        if let Some(r) = self.lock().request.as_mut() {
            r.message = message.to_string();
        }
    }

    /// Stops transmitting now, before anything else: the audio goes silent
    /// (a VOX radio drops out), the radio is unkeyed on a path of its own
    /// without waiting for a key command in progress, and once that command
    /// is over it is unkeyed again, in case it went through late.
    pub fn halt(&self) {
        self.output.stop();
        let key = self.keyer();
        if let Some(k) = &key {
            if let Err(e) = k.unkey_now() {
                (self.emit)(TxEvent::Halted {
                    why: Halt::StillOnAir,
                    detail: e,
                });
            }
        }
        stop_now(&mut self.lock(), &*self.output, key.as_deref(), &*self.emit);
    }

    /// Keys the radio through `keyer` from now on (`None`: VOX). Stops any
    /// transmission first, unkeying through the old one.
    pub fn set_keyer(&self, keyer: Option<Arc<dyn Keyer>>) {
        self.halt();
        *self.keyer.lock().unwrap_or_else(|e| e.into_inner()) = keyer;
    }

    /// Whether the radio is keyed through CAT (otherwise by its VOX).
    pub fn has_keyer(&self) -> bool {
        self.keyer().is_some()
    }

    fn keyer(&self) -> Option<Arc<dyn Keyer>> {
        self.keyer.lock().unwrap_or_else(|e| e.into_inner()).clone()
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

/// Drops the request, silences the audio and unkeys the radio. The unkey
/// command always goes out: what openft believes about the radio may be wrong.
fn stop_now(s: &mut State, out: &dyn Output, key: Option<&dyn Keyer>, emit: &dyn Fn(TxEvent)) {
    s.request = None;
    if s.tune.take().is_some() {
        emit(TxEvent::Off);
    }
    out.stop();
    if key.is_some() {
        s.keyed = true;
    }
    set_key(s, key, false, emit);
}

/// Keys or unkeys the radio when it is not already so. Returns false when
/// the radio refused.
fn set_key(s: &mut State, key: Option<&dyn Keyer>, on: bool, emit: &dyn Fn(TxEvent)) -> bool {
    let Some(k) = key else { return true };
    if s.keyed == on {
        return true;
    }
    if on {
        // from here on the radio may be on the air, whatever its answer says
        s.keyed = true;
    }
    match k.key(on) {
        Ok(()) => {
            s.keyed = on;
            s.unkey_failed = false;
            true
        }
        Err(e) if on => {
            emit(TxEvent::Halted {
                why: Halt::KeyRefused,
                detail: e,
            });
            false
        }
        Err(e) => {
            if !s.unkey_failed {
                s.unkey_failed = true;
                emit(TxEvent::Halted {
                    why: Halt::UnkeyFailed,
                    detail: e,
                });
            }
            false
        }
    }
}

fn tick(
    s: &mut State,
    now: f64,
    out: &dyn Output,
    key: Option<&dyn Keyer>,
    emit: &dyn Fn(TxEvent),
) {
    let watchdog = if s.watchdog_s > 0.0 {
        s.watchdog_s
    } else {
        WATCHDOG_S
    };
    if s.request.is_some() && now - s.last_user_s > watchdog {
        stop_now(s, out, key, emit);
        emit(TxEvent::Halted {
            why: Halt::Watchdog,
            detail: String::new(),
        });
    }

    // what is queued or on the air
    if let Some((slot_ms, msg)) = s.queued.clone() {
        let start = slot_ms as f64 / 1000.0 + TX_START_S;
        let end = start + f64::from(s.mode.min_signal_seconds()) + PTT_TAIL_S;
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

    queue(s, now, out, emit);

    if s.tune.is_some_and(|until| now >= until) {
        s.tune = None;
        out.stop();
        emit(TxEvent::Off);
    }

    // the radio is keyed from just before the audio until just after it
    let want = s.tune.is_some()
        || s.request.is_some()
            && s.queued.as_ref().is_some_and(|(ms, _)| {
                let start = *ms as f64 / 1000.0 + TX_START_S;
                now >= start - PTT_LEAD_S
            });
    if !set_key(s, key, want, emit) && want {
        stop_now(s, out, key, emit);
    }
}

/// A steady tone as strong as a transmission (peak 1), with soft edges so it
/// doesn't click.
fn tone(freq_hz: f32, rate: u32, seconds: f64) -> Vec<f32> {
    let n = (seconds * f64::from(rate)) as usize;
    let ramp = (rate / 100) as usize; // 10 ms
    let step = std::f32::consts::TAU * freq_hz / rate as f32;
    (0..n)
        .map(|i| {
            let edge = i.min(n - 1 - i);
            let env = if edge < ramp {
                0.5 - 0.5 * (std::f32::consts::PI * edge as f32 / ramp as f32).cos()
            } else {
                1.0
            };
            (step * i as f32).sin() * env
        })
        .collect()
}

/// Starts a tune: the tone plays now and the radio is keyed on the next tick.
fn begin_tune(s: &mut State, now: f64, out: &dyn Output, freq_hz: f32, emit: &dyn Fn(TxEvent)) {
    out.stop();
    out.play(tone(freq_hz, out.rate(), TUNE_S), now + PTT_LEAD_S);
    s.tune = Some(now + TUNE_S);
    emit(TxEvent::Tune {
        until_ms: ((now + TUNE_S) * 1000.0) as i64,
    });
}

/// Encodes and queues the message for the next slot it can still make.
fn queue(s: &mut State, now: f64, out: &dyn Output, emit: &dyn Fn(TxEvent)) {
    let Some(r) = s.request.clone() else { return };
    if r.message.is_empty() {
        // holding: a slot prepared before the hold came does not go out
        if !s.on_air && s.queued.take().is_some() {
            out.stop();
        }
        return;
    }
    let slot = next_slot(now - TX_START_S, r.even, s.mode); // the slot we can still prepare
    let slot_ms = (slot * 1000.0).round() as i64;
    let ready = now >= slot + TX_START_S - QUEUE_AHEAD_S - 1.0;
    let changed = s
        .queued
        .as_ref()
        .is_some_and(|(ms, m)| *ms == slot_ms && *m != r.message && now < slot + TX_START_S);
    let fresh = s.queued.as_ref().is_none_or(|(ms, _)| *ms != slot_ms);
    if ready && (fresh || changed) && (fresh && !s.on_air || changed) {
        match openft_decoder_ft8lib::encode(s.mode, &r.message, r.freq_hz, out.rate()) {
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
                    why: Halt::BadMessage,
                    detail: e.to_string(),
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

    /// A radio keyed through CAT: records each command, and can refuse.
    #[derive(Default)]
    struct FakeKey {
        sent: Mutex<Vec<bool>>,
        refuse_on: AtomicBool,
        refuse_off: AtomicBool,
    }
    impl Keyer for FakeKey {
        fn key(&self, on: bool) -> Result<(), String> {
            let refuse = if on {
                &self.refuse_on
            } else {
                &self.refuse_off
            };
            if refuse.load(Ordering::Relaxed) {
                return Err("RPRT -9".into());
            }
            self.sent.lock().unwrap().push(on);
            Ok(())
        }
    }
    impl FakeKey {
        fn sent(&self) -> Vec<bool> {
            self.sent.lock().unwrap().clone()
        }
    }

    /// Start of an even slot (1_765_000_020 / 15 = 117_666_668).
    const T0: f64 = 1_765_000_020.0;

    fn run(s: &mut State, out: &Fake, from: f64, to: f64) -> Vec<TxEvent> {
        run_keyed(s, out, None, from, to)
    }

    fn run_keyed(
        s: &mut State,
        out: &Fake,
        key: Option<&FakeKey>,
        from: f64,
        to: f64,
    ) -> Vec<TxEvent> {
        let events = Mutex::new(Vec::new());
        let mut t = from;
        while t < to {
            tick(s, t, out, key.map(|k| k as &dyn Keyer), &|e| {
                events.lock().unwrap().push(e)
            });
            t += 0.05;
        }
        events.into_inner().unwrap()
    }

    #[test]
    fn keys_just_before_the_audio_and_unkeys_after_it() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        request(&mut s, "CQ PY4KS GH80", true, T0 - 2.0);
        let start = T0 + TX_START_S; // first even slot after T0 - 2 s
        run_keyed(
            &mut s,
            &out,
            Some(&key),
            T0 - 2.0,
            start - PTT_LEAD_S - 0.06,
        );
        assert!(key.sent().is_empty(), "not keyed before the lead time");
        run_keyed(&mut s, &out, Some(&key), start - PTT_LEAD_S - 0.06, start);
        assert_eq!(key.sent(), [true], "keyed before the audio starts");
        run_keyed(&mut s, &out, Some(&key), start, start + 12.64);
        assert_eq!(key.sent(), [true], "still keyed while the audio plays");
        run_keyed(
            &mut s,
            &out,
            Some(&key),
            start + 12.64,
            start + 12.64 + PTT_TAIL_S + 0.1,
        );
        assert_eq!(key.sent(), [true, false], "unkeyed once the audio is out");
        assert!(s.request.is_some(), "and goes on to the next slot");
    }

    #[test]
    fn stopping_unkeys_at_once() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        request(&mut s, "CQ PY4KS GH80", true, T0 - 2.0);
        let start = T0 + TX_START_S; // first even slot after T0 - 2 s
        run_keyed(&mut s, &out, Some(&key), T0 - 2.0, start + 2.0);
        stop_now(&mut s, &out, Some(&key), &|_| {});
        assert_eq!(key.sent(), [true, false]);
        assert!(s.request.is_none());
        run_keyed(&mut s, &out, Some(&key), start + 2.0, start + 60.0);
        assert_eq!(key.sent(), [true, false], "nothing else after stopping");
    }

    #[test]
    fn watchdog_unkeys() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        request(&mut s, "CQ PY4KS GH80", true, T0);
        run_keyed(&mut s, &out, Some(&key), T0, T0 + WATCHDOG_S + 15.0);
        assert_eq!(key.sent().last(), Some(&false));
        assert!(s.request.is_none());
    }

    #[test]
    fn a_radio_that_refuses_to_key_stops_the_transmission() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        key.refuse_on.store(true, Ordering::Relaxed);
        request(&mut s, "CQ PY4KS GH80", true, T0);
        let ev = run_keyed(&mut s, &out, Some(&key), T0, T0 + 60.0);
        assert!(s.request.is_none());
        assert!(
            *out.stops.lock().unwrap() >= 1,
            "the queued audio is cancelled"
        );
        assert_eq!(
            ev.iter()
                .filter(|e| matches!(e, TxEvent::Halted { .. }))
                .count(),
            1
        );
        assert!(!ev.iter().any(|e| matches!(e, TxEvent::OnAir { .. })));
    }

    #[test]
    fn a_key_command_that_fails_may_still_have_keyed_the_radio_so_it_is_unkeyed() {
        // e.g. the radio went on the air but its answer timed out
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        key.refuse_on.store(true, Ordering::Relaxed);
        request(&mut s, "CQ PY4KS GH80", true, T0);
        run_keyed(&mut s, &out, Some(&key), T0, T0 + 20.0);
        assert_eq!(key.sent(), [false], "T 0 goes out after the failed T 1");
    }

    #[test]
    fn stop_always_unkeys_whatever_openft_believes() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        stop_now(&mut s, &out, Some(&key), &|_| {});
        assert_eq!(key.sent(), [false]);
    }

    #[test]
    fn tune_keys_at_once_plays_a_steady_tone_and_ends_by_itself() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        let emit = |_: TxEvent| {};
        begin_tune(&mut s, T0, &out, 1500.0, &emit);
        run_keyed(&mut s, &out, Some(&key), T0, T0 + 1.0);
        assert_eq!(key.sent(), [true], "on the air at once");
        let played = out.played.lock().unwrap().clone();
        assert_eq!(played.len(), 1);
        assert_eq!(played[0].0, (TUNE_S * 12_000.0) as usize);
        assert!(
            (played[0].1 - (T0 + PTT_LEAD_S)).abs() < 0.01,
            "starts just after keying"
        );
        run_keyed(&mut s, &out, Some(&key), T0 + 1.0, T0 + TUNE_S + 0.5);
        assert_eq!(key.sent(), [true, false], "and off after {TUNE_S} s");
        assert!(s.tune.is_none());
    }

    #[test]
    fn stop_ends_a_tune_at_once() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        begin_tune(&mut s, T0, &out, 1500.0, &|_| {});
        run_keyed(&mut s, &out, Some(&key), T0, T0 + 2.0);
        stop_now(&mut s, &out, Some(&key), &|_| {});
        assert!(s.tune.is_none());
        assert_eq!(key.sent(), [true, false]);
        run_keyed(&mut s, &out, Some(&key), T0 + 2.0, T0 + 10.0);
        assert_eq!(key.sent(), [true, false], "nothing after stopping");
    }

    #[test]
    fn the_tune_tone_is_as_strong_as_a_transmission_and_starts_softly() {
        let t = tone(1500.0, 12_000, 1.0);
        assert_eq!(t.len(), 12_000);
        assert!(t[0].abs() < 0.01, "no click at the start");
        let peak = t.iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!((0.99..=1.0).contains(&peak), "{peak}");
    }

    /// A radio whose answer to "T 1" takes 2 s.
    #[derive(Default)]
    struct SlowKey {
        sent: Mutex<Vec<&'static str>>,
    }
    impl Keyer for SlowKey {
        fn key(&self, on: bool) -> Result<(), String> {
            if on {
                std::thread::sleep(Duration::from_secs(2));
            }
            self.sent
                .lock()
                .unwrap()
                .push(if on { "T 1" } else { "T 0" });
            Ok(())
        }
        fn unkey_now(&self) -> Result<(), String> {
            self.sent.lock().unwrap().push("stop");
            Ok(())
        }
    }

    #[test]
    fn stop_does_not_wait_for_a_key_command_in_progress() {
        let tx = Tx::new(Arc::new(Fake::default()), Arc::new(|_| {}));
        let key = Arc::new(SlowKey::default());
        tx.set_keyer(Some(key.clone()));
        key.sent.lock().unwrap().clear();
        {
            // on the air since a second ago: the next tick keys
            let mut s = tx.lock();
            let now = now_s();
            s.request = Some(Request {
                message: "CQ PY4KS GH80".into(),
                freq_hz: 1500.0,
                even: true,
            });
            s.last_user_s = now;
            s.queued = Some((((now - 1.0) * 1000.0) as i64, "CQ PY4KS GH80".into()));
        }
        std::thread::sleep(Duration::from_millis(300)); // "T 1" is now hanging
        let t = std::time::Instant::now();
        let tx = Arc::new(tx);
        let stopper = {
            let tx = tx.clone();
            std::thread::spawn(move || tx.halt())
        };
        while !key.sent.lock().unwrap().contains(&"stop") {
            assert!(
                t.elapsed() < Duration::from_millis(300),
                "stop waited for T 1"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        stopper.join().unwrap();
        let sent = key.sent.lock().unwrap().clone();
        assert_eq!(sent.first(), Some(&"stop"), "{sent:?}");
        assert_eq!(
            sent.last(),
            Some(&"T 0"),
            "unkeyed again after a late T 1: {sent:?}"
        );
    }

    #[test]
    fn a_failed_unkey_is_retried_and_reported_once() {
        let (mut s, out, key) = (State::default(), Fake::default(), FakeKey::default());
        request(&mut s, "CQ PY4KS GH80", true, T0 - 2.0);
        let start = T0 + TX_START_S; // first even slot after T0 - 2 s
        run_keyed(&mut s, &out, Some(&key), T0 - 2.0, start + 1.0);
        key.refuse_off.store(true, Ordering::Relaxed);
        let ev = Mutex::new(Vec::new());
        stop_now(&mut s, &out, Some(&key), &|e| ev.lock().unwrap().push(e));
        let mut ev = ev.into_inner().unwrap();
        ev.extend(run_keyed(
            &mut s,
            &out,
            Some(&key),
            start + 1.0,
            start + 3.0,
        ));
        assert_eq!(
            ev.iter()
                .filter(|e| matches!(e, TxEvent::Halted { .. }))
                .count(),
            1,
            "{ev:?}"
        );
        key.refuse_off.store(false, Ordering::Relaxed);
        run_keyed(&mut s, &out, Some(&key), start + 3.0, start + 3.2);
        assert_eq!(
            key.sent(),
            [true, false],
            "unkeyed as soon as the radio answers"
        );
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
            assert_eq!((start - TX_START_S) % 15.0, 0.0);
            assert_eq!(is_even_slot(((start - TX_START_S) * 1000.0) as i64), even);
            assert!(start > T0 && start < T0 + 31.0);
            assert!(ev.iter().any(
                |e| matches!(e, TxEvent::OnAir { message, .. } if message == "CQ PY4KS GH80")
            ));
        }
    }

    #[test]
    fn ft4_plays_short_signals_in_its_seven_and_a_half_second_slots() {
        let (mut s, out) = (State::default(), Fake::default());
        s.mode = Mode::Ft4;
        request(&mut s, "CQ PY4KS GH80", true, T0 - 1.0);
        let ev = run(&mut s, &out, T0 - 1.0, T0 + 31.0);
        let played = out.played.lock().unwrap().clone();
        assert_eq!(played[0].0, 60_480, "5.04 s at 12 kHz");
        let starts: Vec<f64> = played.iter().map(|p| p.1 - T0 - TX_START_S).collect();
        assert_eq!(starts, [0.0, 15.0, 30.0], "every other 7.5 s slot");
        // on the air for the signal only, then off well before the next slot
        let on = ev
            .iter()
            .position(|e| matches!(e, TxEvent::OnAir { .. }))
            .unwrap();
        assert!(matches!(
            ev[on + 1..]
                .iter()
                .find(|e| !matches!(e, TxEvent::Queued { .. })),
            Some(TxEvent::Off)
        ));
    }

    #[test]
    fn switching_mode_drops_what_was_queued_in_the_old_one() {
        let out: Arc<Fake> = Arc::default();
        let tx = Tx::new(out.clone(), Arc::new(|_| {}));
        tx.start("CQ PY4KS GH80", 1500.0, true, Mode::Ft8, WATCHDOG_S);
        let stops = *out.stops.lock().unwrap();
        tx.start("CQ PY4KS GH80", 1500.0, true, Mode::Ft4, WATCHDOG_S);
        assert_eq!(*out.stops.lock().unwrap(), stops + 1);
        assert_eq!(tx.lock().mode, Mode::Ft4);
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
        let start = next_slot(T0, true, Mode::Ft8);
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
    fn watchdog_follows_the_limit_the_transmission_started_with() {
        let (mut s, out) = (State::default(), Fake::default());
        request(&mut s, "CQ PY4KS GH80", true, T0);
        s.watchdog_s = 60.0;
        let ev = run(&mut s, &out, T0, T0 + 59.0);
        assert!(!ev.iter().any(|e| matches!(e, TxEvent::Halted { .. })));
        let ev = run(&mut s, &out, T0 + 59.0, T0 + 62.0);
        assert!(ev.iter().any(|e| matches!(e, TxEvent::Halted { .. })));
    }

    #[test]
    fn an_empty_message_holds_without_sending() {
        let (mut s, out) = (State::default(), Fake::default());
        request(&mut s, "K1ABC PY4KS RR73", true, T0 - 2.0);
        // the next even slot is already prepared when the hold comes
        run(&mut s, &out, T0 - 2.0, T0 - 0.5);
        assert_eq!(out.played.lock().unwrap().len(), 1);
        s.request.as_mut().unwrap().message.clear();
        let ev = run(&mut s, &out, T0 - 0.5, T0 + 60.0);
        assert!(
            !ev.iter().any(|e| matches!(e, TxEvent::OnAir { .. })),
            "{ev:?}"
        );
        assert!(
            *out.stops.lock().unwrap() >= 1,
            "the prepared slot was dropped"
        );
        assert_eq!(out.played.lock().unwrap().len(), 1);
        assert!(s.request.is_some(), "still armed");
        // a message again: it goes out in the next slot of its period
        s.request.as_mut().unwrap().message = "K1ABC PY4KS RR73".into();
        let ev = run(&mut s, &out, T0 + 60.0, T0 + 75.0);
        assert!(
            ev.iter().any(|e| matches!(e, TxEvent::OnAir { .. })),
            "{ev:?}"
        );
    }

    #[test]
    fn nothing_plays_without_a_request() {
        let (mut s, out) = (State::default(), Fake::default());
        run(&mut s, &out, T0, T0 + 120.0);
        assert!(out.played.lock().unwrap().is_empty());
    }
}
