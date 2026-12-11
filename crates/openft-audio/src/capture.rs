use std::any::Any;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, StreamTrait};
use openft_core::UtcInstant;

use crate::{devices, level_db, AudioError, Resampler};

/// What a running capture reports.
#[derive(Debug, Clone, PartialEq)]
pub enum AudioEvent {
    /// 12 kHz mono audio; `first_sample_time` is when its first sample was captured.
    Block {
        first_sample_time: UtcInstant,
        samples: Vec<f32>,
        level_db: f32,
    },
    /// The input stopped (cable pulled, device gone); reconnection is being tried.
    Lost(String),
    /// The input is back after a [`AudioEvent::Lost`].
    Restored,
}

/// Receives raw interleaved samples with their sample rate and channel count.
/// Receives interleaved audio: samples, rate, channels, and how many seconds
/// ago the first frame was captured (backend latency included).
pub(crate) type Sink = Box<dyn FnMut(&[f32], u32, u16, f64) + Send>;
/// Receives a stream error.
pub(crate) type OnError = Box<dyn FnMut(String) + Send>;

/// Something that can open an audio input. Lets tests replace the sound card.
pub(crate) trait Backend: Send + 'static {
    /// Starts streaming into `sink`. The returned guard keeps the stream alive.
    fn open(&mut self, sink: Sink, on_error: OnError) -> Result<Box<dyn Any>, String>;
}

struct CpalBackend {
    query: String,
}

/// Audio blocks requested from the sound card per second.
const BLOCKS_PER_SECOND: u32 = 20;

impl Backend for CpalBackend {
    fn open(&mut self, sink: Sink, on_error: OnError) -> Result<Box<dyn Any>, String> {
        // a dropped connection to the sound server is let go, so the next attempt reconnects
        self.open_stream(sink, on_error)
            .inspect_err(|e| devices::check_host(e))
    }
}

impl CpalBackend {
    fn open_stream(
        &mut self,
        mut sink: Sink,
        mut on_error: OnError,
    ) -> Result<Box<dyn Any>, String> {
        let device = devices::find_device(&self.query).map_err(|e| e.to_string())?;
        let cfg = device.default_input_config().map_err(|e| e.to_string())?;
        let (rate, channels) = (cfg.sample_rate(), cfg.channels());
        let mut config = cfg.config();
        // Small blocks keep latency low: PulseAudio's default buffer holds
        // about 2 s, which would show each slot's decodes 2 s late.
        if let cpal::SupportedBufferSize::Range { min, max } = *cfg.buffer_size() {
            config.buffer_size =
                cpal::BufferSize::Fixed((rate / BLOCKS_PER_SECOND).clamp(min, max));
        }
        let stream = device
            .build_input_stream::<f32, _, _>(
                config,
                move |data: &[f32], info: &cpal::InputCallbackInfo| {
                    let frames = data.len() / usize::from(channels.max(1));
                    let ts = info.timestamp();
                    // fall back to the block length when the backend gives no latency
                    let ago = ts
                        .callback
                        .checked_duration_since(ts.capture)
                        .map(|d| d.as_secs_f64())
                        .filter(|&d| d > 0.0)
                        .unwrap_or(frames as f64 / f64::from(rate));
                    sink(data, rate, channels, ago)
                },
                move |e| {
                    let e = e.to_string();
                    devices::check_host(&e);
                    on_error(e)
                },
                None,
            )
            .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        Ok(Box::new(stream))
    }
}

/// A running audio capture. Dropping it stops the capture.
pub struct Capture {
    rx: Receiver<AudioEvent>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Capture {
    /// Opens the input whose id (or part of its id or name) is `device`.
    pub fn start(device: &str) -> Result<Capture, AudioError> {
        Self::with_backend(
            CpalBackend {
                query: device.to_string(),
            },
            Duration::from_secs(2),
            Duration::from_secs(3),
        )
    }

    /// `retry`: pause between reconnection attempts. `stall`: silence from
    /// the backend this long counts as a lost input (some servers just stop
    /// sending when a USB card disappears).
    pub(crate) fn with_backend(
        mut backend: impl Backend,
        retry: Duration,
        stall: Duration,
    ) -> Result<Capture, AudioError> {
        let (tx, rx) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let thread = std::thread::spawn(move || {
            supervise(&mut backend, &tx, &stop2, retry, stall, ready_tx)
        });
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Capture {
                rx,
                stop,
                thread: Some(thread),
            }),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(AudioError::Backend(e))
            }
            Err(_) => Err(AudioError::Backend(
                "audio thread ended unexpectedly".into(),
            )),
        }
    }

    /// Events in capture order.
    pub fn blocks(&self) -> &Receiver<AudioEvent> {
        &self.rx
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn supervise(
    backend: &mut impl Backend,
    tx: &Sender<AudioEvent>,
    stop: &AtomicBool,
    retry: Duration,
    stall: Duration,
    ready: Sender<Result<(), String>>,
) {
    let mut ready = Some(ready);
    let mut lost = false;
    while !stop.load(Ordering::Relaxed) {
        let (err_tx, err_rx) = mpsc::channel::<String>();
        let last_data = Arc::new(AtomicU64::new(now_ms()));
        let on_error: OnError = Box::new(move |e| {
            let _ = err_tx.send(e);
        });
        match backend.open(make_sink(tx.clone(), last_data.clone()), on_error) {
            Ok(guard) => {
                if let Some(r) = ready.take() {
                    let _ = r.send(Ok(()));
                }
                if std::mem::take(&mut lost) {
                    let _ = tx.send(AudioEvent::Restored);
                }
                last_data.store(now_ms(), Ordering::Relaxed);
                let reason = loop {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    match err_rx.recv_timeout(Duration::from_millis(20)) {
                        Ok(e) => break e,
                        Err(RecvTimeoutError::Disconnected) => {
                            std::thread::sleep(Duration::from_millis(20))
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    let silent = now_ms().saturating_sub(last_data.load(Ordering::Relaxed));
                    if silent > stall.as_millis() as u64 {
                        break "no audio from the input".to_string();
                    }
                };
                drop(guard);
                let _ = tx.send(AudioEvent::Lost(reason));
                lost = true;
            }
            Err(e) => {
                if let Some(r) = ready.take() {
                    let _ = r.send(Err(e));
                    return;
                }
                if !lost {
                    let _ = tx.send(AudioEvent::Lost(e));
                    lost = true;
                }
            }
        }
        let until = now_ms() + retry.as_millis() as u64;
        while now_ms() < until && !stop.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

/// Resamples incoming audio, timestamps it and forwards it as blocks.
fn make_sink(tx: Sender<AudioEvent>, last_data: Arc<AtomicU64>) -> Sink {
    let mut state: Option<(u32, u16, Resampler, Timeline)> = None;
    Box::new(move |data, rate, channels, ago| {
        let arrived = now_utc();
        last_data.store(now_ms(), Ordering::Relaxed);
        if state.as_ref().map(|(r, c, ..)| (*r, *c)) != Some((rate, channels)) {
            state = Some((
                rate,
                channels,
                Resampler::new(rate, channels),
                Timeline::default(),
            ));
        }
        let (_, _, resampler, timeline) = state.as_mut().expect("set above");
        let first_in = arrived - ago;
        let samples = resampler.process(data);
        if samples.is_empty() {
            return;
        }
        let t = timeline.place(first_in - resampler.delay_s(), samples.len());
        let _ = tx.send(AudioEvent::Block {
            first_sample_time: UtcInstant(t),
            level_db: level_db(&samples),
            samples,
        });
    })
}

/// Turns noisy per-block capture times into a continuous sample clock.
///
/// Each block's own capture time jitters by a few ms. Placing blocks by it
/// leaves tiny gaps and overlaps that break the phase of FT8 tones, so blocks
/// are placed back to back and the clock only follows the measured times
/// slowly (or jumps after a real gap, like a dropped buffer).
#[derive(Default)]
struct Timeline {
    origin: Option<f64>,
    count: u64,
}

impl Timeline {
    /// A measured time this far off the running clock means audio was lost.
    const RESYNC_S: f64 = 0.1;
    /// Share of each block's error the clock corrects.
    const TRACK: f64 = 0.001;

    /// Time of the first of `n` new 12 kHz samples measured at `measured`.
    fn place(&mut self, measured: f64, n: usize) -> f64 {
        let rate = f64::from(openft_core::SLOT_SAMPLE_RATE);
        let estimate = measured - self.count as f64 / rate;
        let origin = match self.origin {
            Some(o) if (estimate - o).abs() < Self::RESYNC_S => o + (estimate - o) * Self::TRACK,
            _ => estimate,
        };
        self.origin = Some(origin);
        let t = origin + self.count as f64 / rate;
        self.count += n as u64;
        t
    }
}

fn now_ms() -> u64 {
    (now_utc() * 1000.0) as u64
}

fn now_utc() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// A fake sound card the test controls.
    #[derive(Default)]
    struct Card {
        sink: Option<Sink>,
        on_error: Option<OnError>,
        unplugged: bool,
    }

    #[derive(Clone, Default)]
    struct Fake(Arc<Mutex<Card>>);

    impl Fake {
        fn feed(&self, n: usize) {
            self.feed_late(n, n as f64 / 48_000.0);
        }
        /// Delivers `n` frames whose first frame was captured `ago` seconds earlier.
        fn feed_late(&self, n: usize, ago: f64) {
            let mut c = self.0.lock().unwrap();
            if let Some(s) = c.sink.as_mut() {
                s(&vec![0.1; n * 2], 48_000, 2, ago);
            }
        }
        fn unplug(&self) {
            let mut c = self.0.lock().unwrap();
            c.unplugged = true;
            c.sink = None;
            if let Some(mut e) = c.on_error.take() {
                e("device removed".into());
            }
        }
        fn plug(&self) {
            self.0.lock().unwrap().unplugged = false;
        }
        fn is_open(&self) -> bool {
            self.0.lock().unwrap().sink.is_some()
        }
    }

    impl Backend for Fake {
        fn open(&mut self, sink: Sink, on_error: OnError) -> Result<Box<dyn Any>, String> {
            let mut c = self.0.lock().unwrap();
            if c.unplugged {
                return Err("device not found".into());
            }
            c.sink = Some(sink);
            c.on_error = Some(on_error);
            Ok(Box::new(()))
        }
    }

    fn wait_until(f: impl Fn() -> bool) {
        for _ in 0..200 {
            if f() {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("timed out");
    }

    fn next_block(c: &Capture) -> (f64, usize, f32) {
        match c.blocks().recv_timeout(Duration::from_secs(2)).unwrap() {
            AudioEvent::Block {
                first_sample_time,
                samples,
                level_db,
            } => (first_sample_time.0, samples.len(), level_db),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn blocks_are_resampled_and_timestamped() {
        let fake = Fake::default();
        let cap = Capture::with_backend(
            fake.clone(),
            Duration::from_millis(20),
            Duration::from_millis(500),
        )
        .unwrap();
        wait_until(|| fake.is_open());
        let before = now_utc();
        fake.feed(4800); // 0.1 s at 48 kHz
        let (t, n, db) = next_block(&cap);
        assert!((n as i64 - 1200).abs() <= 40, "{n} samples");
        // captured ~0.1 s before it was delivered, minus the filter delay
        assert!(t < before && t > before - 0.5, "t {t} vs {before}");
        assert!(db > 60.0, "level {db}");
    }

    #[test]
    fn timeline_keeps_blocks_back_to_back() {
        let mut tl = Timeline::default();
        let t0 = 1_765_000_000.0;
        let jitter = [0.004, -0.003, 0.005, -0.005, 0.0, 0.002];
        let mut prev = tl.place(t0, 600);
        for (i, j) in jitter.iter().cycle().take(200).enumerate() {
            let measured = t0 + (i + 1) as f64 * 0.05 + j;
            let t = tl.place(measured, 600);
            // next block starts exactly where the previous one ended (< 1/10 sample)
            assert!(
                (t - prev - 0.05).abs() < 1.0 / 120_000.0,
                "block {i}: {}",
                t - prev
            );
            prev = t;
        }
        // 10 s in, the clock still matches the measured times on average
        assert!((prev - (t0 + 200.0 * 0.05)).abs() < 0.005);
        // a real gap (lost buffer) makes it jump
        let after_gap = tl.place(t0 + 20.0, 600);
        assert!((after_gap - (t0 + 20.0)).abs() < 1e-6);
    }

    #[test]
    fn timestamps_include_backend_latency() {
        // PulseAudio may hand over audio ~2 s after it was captured
        let fake = Fake::default();
        let cap = Capture::with_backend(
            fake.clone(),
            Duration::from_millis(20),
            Duration::from_millis(500),
        )
        .unwrap();
        wait_until(|| fake.is_open());
        let before = now_utc();
        fake.feed_late(4800, 2.0);
        let (t, _, _) = next_block(&cap);
        assert!(
            (t - (before - 2.0)).abs() < 0.05,
            "t {t} vs {}",
            before - 2.0
        );
    }

    #[test]
    fn capture_lost_and_restored() {
        let fake = Fake::default();
        let cap = Capture::with_backend(
            fake.clone(),
            Duration::from_millis(20),
            Duration::from_millis(500),
        )
        .unwrap();
        wait_until(|| fake.is_open());
        fake.unplug();
        assert!(matches!(
            cap.blocks().recv_timeout(Duration::from_secs(2)).unwrap(),
            AudioEvent::Lost(_)
        ));
        std::thread::sleep(Duration::from_millis(100)); // retries fail while unplugged
        fake.plug();
        assert_eq!(
            cap.blocks().recv_timeout(Duration::from_secs(2)).unwrap(),
            AudioEvent::Restored
        );
        wait_until(|| fake.is_open());
        fake.feed(4800);
        next_block(&cap);
    }

    #[test]
    fn silent_input_counts_as_lost() {
        let fake = Fake::default();
        let cap = Capture::with_backend(
            fake.clone(),
            Duration::from_millis(20),
            Duration::from_millis(150),
        )
        .unwrap();
        // the card stays open but sends nothing
        let ev = cap.blocks().recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(ev, AudioEvent::Lost("no audio from the input".into()));
    }

    #[test]
    fn start_fails_when_device_missing() {
        let fake = Fake::default();
        fake.0.lock().unwrap().unplugged = true;
        assert!(
            Capture::with_backend(fake, Duration::from_millis(20), Duration::from_millis(500))
                .is_err()
        );
    }
}
