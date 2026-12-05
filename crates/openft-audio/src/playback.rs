//! Transmit audio: plays a clip on an output device starting at a UTC time.
//!
//! The output stream runs all the time and plays silence when idle, so a
//! clip starts exactly on time. With VOX, the radio transmits while the clip
//! plays: [`Playback::stop`] silences it at once.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cpal::traits::{DeviceTrait, StreamTrait};

use crate::{devices, AudioError};

/// A clip waiting to play or playing.
#[derive(Debug, Default)]
pub(crate) struct Queue {
    /// Mono samples at the device rate.
    clip: Vec<f32>,
    /// UTC time of the clip's first sample.
    start_at: f64,
    /// Next sample to play; None until playback reached `start_at`.
    pos: Option<usize>,
    /// Output gain, 0 to 1.
    gain: f32,
}

impl Queue {
    fn playing(&self) -> bool {
        !self.clip.is_empty()
    }
}

/// Fills an interleaved output buffer whose first frame plays at `now`.
/// A clip that should already have started skips its late part, so the
/// rest keeps its place in the slot.
pub(crate) fn fill(out: &mut [f32], channels: usize, rate: u32, now: f64, q: &mut Queue) {
    let channels = channels.max(1);
    for (i, frame) in out.chunks_mut(channels).enumerate() {
        let mut v = 0.0;
        if q.playing() {
            let t = now + i as f64 / f64::from(rate);
            if q.pos.is_none() && t >= q.start_at {
                q.pos = Some(((t - q.start_at) * f64::from(rate)).round() as usize);
            }
            if let Some(p) = q.pos {
                if let Some(s) = q.clip.get(p) {
                    v = s * q.gain;
                    q.pos = Some(p + 1);
                }
                if p + 1 >= q.clip.len() {
                    *q = Queue {
                        gain: q.gain,
                        ..Queue::default()
                    };
                }
            }
        }
        frame.fill(v);
    }
}

/// A running output stream for transmit audio. Dropping it closes the device.
pub struct Playback {
    queue: Arc<Mutex<Queue>>,
    rate: u32,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Playback {
    /// Opens the output whose id (or part of its id or name) is `device`.
    pub fn start(device: &str) -> Result<Playback, AudioError> {
        let queue = Arc::new(Mutex::new(Queue::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let (ready_tx, ready_rx) = mpsc::channel();
        let (q, s, query) = (queue.clone(), stop.clone(), device.to_string());
        // cpal streams are not Send on every platform: keep it on its own thread
        let thread = std::thread::spawn(move || match open(&query, q) {
            Ok((stream, rate)) => {
                let _ = ready_tx.send(Ok(rate));
                while !s.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(50));
                }
                drop(stream);
            }
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
        });
        match ready_rx.recv() {
            Ok(Ok(rate)) => Ok(Playback {
                queue,
                rate,
                stop,
                thread: Some(thread),
            }),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err(AudioError::Backend("audio output thread ended".into())),
        }
    }

    /// Sample rate clips must be made at.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Plays mono `clip` (at [`Playback::rate`]) from UTC time `start_at`,
    /// replacing whatever was queued.
    pub fn play(&self, clip: Vec<f32>, start_at: f64) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        *q = Queue {
            clip,
            start_at,
            pos: None,
            gain: q.gain,
        };
    }

    /// Silences the output now.
    pub fn stop(&self) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        *q = Queue {
            gain: q.gain,
            ..Queue::default()
        };
    }

    /// True while a clip is queued or playing.
    pub fn is_playing(&self) -> bool {
        self.queue.lock().map(|q| q.playing()).unwrap_or(false)
    }

    /// Output level, 0.0 to 1.0.
    pub fn set_gain(&self, gain: f32) {
        self.queue.lock().unwrap_or_else(|e| e.into_inner()).gain = gain.clamp(0.0, 1.0);
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        self.stop();
        self.stop.store(true, Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Small blocks keep the start time accurate.
const BLOCKS_PER_SECOND: u32 = 50;

fn open(query: &str, queue: Arc<Mutex<Queue>>) -> Result<(cpal::Stream, u32), AudioError> {
    let backend = |e: &dyn std::fmt::Display| AudioError::Backend(e.to_string());
    let device = devices::find_output(query)?;
    let cfg = device.default_output_config().map_err(|e| backend(&e))?;
    let (rate, channels) = (cfg.sample_rate(), usize::from(cfg.channels()));
    let mut config = cfg.config();
    if let cpal::SupportedBufferSize::Range { min, max } = *cfg.buffer_size() {
        config.buffer_size = cpal::BufferSize::Fixed((rate / BLOCKS_PER_SECOND).clamp(min, max));
    }
    let stream = device
        .build_output_stream::<f32, _, _>(
            config,
            move |out: &mut [f32], info: &cpal::OutputCallbackInfo| {
                let ts = info.timestamp();
                let ahead = ts
                    .playback
                    .checked_duration_since(ts.callback)
                    .map(|d| d.as_secs_f64())
                    .unwrap_or(0.0);
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs_f64();
                let mut q = queue.lock().unwrap_or_else(|e| e.into_inner());
                fill(out, channels, rate, now + ahead, &mut q);
            },
            |_| {},
            None,
        )
        .map_err(|e| backend(&e))?;
    stream.play().map_err(|e| backend(&e))?;
    Ok((stream, rate))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(clip: Vec<f32>, start_at: f64) -> Queue {
        Queue {
            clip,
            start_at,
            pos: None,
            gain: 0.5,
        }
    }

    #[test]
    fn silent_until_start_then_plays_in_order() {
        let mut q = queue(vec![1.0, 2.0, 3.0], 100.0 + 2.0 / 10.0);
        let mut out = [9.0; 10]; // 5 stereo frames at 10 Hz, from t = 100.0
        fill(&mut out, 2, 10, 100.0, &mut q);
        assert_eq!(out, [0.0, 0.0, 0.0, 0.0, 0.5, 0.5, 1.0, 1.0, 1.5, 1.5]);
        assert!(!q.playing(), "clip done");
    }

    #[test]
    fn late_start_skips_the_late_part() {
        let mut q = queue(vec![1.0, 2.0, 3.0, 4.0], 100.0);
        let mut out = [9.0; 2];
        fill(&mut out, 1, 10, 100.2, &mut q);
        assert_eq!(out, [1.5, 2.0]);
    }

    #[test]
    fn idle_is_silent() {
        let mut q = Queue::default();
        let mut out = [9.0; 4];
        fill(&mut out, 2, 10, 0.0, &mut q);
        assert_eq!(out, [0.0; 4]);
    }
}
