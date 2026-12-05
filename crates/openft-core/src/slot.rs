//! UTC-aligned FT8/FT4 slots and assembly of live audio into slot buffers.

use crate::Mode;

/// Internal sample rate of all slot audio, in Hz.
pub const SLOT_SAMPLE_RATE: u32 = 12_000;

/// A slot whose first audio arrives later than this (seconds after its start)
/// is skipped: decoding it would miss the beginning of every transmission.
pub const MAX_LATE_START_S: f64 = 1.0;

/// Seconds since the Unix epoch, UTC.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub struct UtcInstant(pub f64);

/// One transmit/receive slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SlotId {
    pub mode: Mode,
    /// Slot start in milliseconds since the Unix epoch (FT4 slots start on x.5 s).
    pub start_ms: i64,
}

impl SlotId {
    /// Start time as `HHMMSS` (UTC), the label WSJT-X prints next to decodes.
    pub fn label(&self) -> String {
        let secs = self.start_ms.div_euclid(1000).rem_euclid(86_400);
        format!("{:02}{:02}{:02}", secs / 3600, secs % 3600 / 60, secs % 60)
    }

    fn start_s(&self) -> f64 {
        self.start_ms as f64 / 1000.0
    }
}

/// The slot that contains instant `t`.
pub fn slot_of(mode: Mode, t: UtcInstant) -> SlotId {
    let period_ms = (f64::from(mode.slot_seconds()) * 1000.0) as i64;
    let t_ms = (t.0 * 1000.0).floor() as i64;
    SlotId {
        mode,
        start_ms: t_ms.div_euclid(period_ms) * period_ms,
    }
}

/// How far into a slot the decoder runs, in seconds.
pub fn decode_at_seconds(mode: Mode) -> f32 {
    match mode {
        Mode::Ft8 => 14.0,
        Mode::Ft4 => 6.5,
    }
}

/// Assembles timestamped blocks of 12 kHz mono audio into slot buffers.
#[derive(Debug)]
pub struct SlotCollector {
    mode: Mode,
    current: Option<Partial>,
}

#[derive(Debug)]
struct Partial {
    id: SlotId,
    buf: Vec<f32>,
    /// false when the slot started too late to be decoded
    valid: bool,
    done: bool,
}

impl SlotCollector {
    pub fn new(mode: Mode) -> Self {
        Self {
            mode,
            current: None,
        }
    }

    fn needed(&self) -> usize {
        (decode_at_seconds(self.mode) * SLOT_SAMPLE_RATE as f32) as usize
    }

    /// Adds a block whose first sample was captured at `first_sample_time`.
    ///
    /// Returns a slot once audio reaches [`decode_at_seconds`] into it: the
    /// samples from the slot start up to that point, with gaps filled by zeros.
    ///
    /// A single block longer than a slot can complete more than one slot;
    /// only the last completed one is returned.
    pub fn push(
        &mut self,
        first_sample_time: UtcInstant,
        samples: &[f32],
    ) -> Option<(SlotId, Vec<f32>)> {
        let rate = f64::from(SLOT_SAMPLE_RATE);
        let period = f64::from(self.mode.slot_seconds());
        let mut out = None;
        let mut offset = 0;
        // split the block at slot boundaries
        while offset < samples.len() {
            let t = first_sample_time.0 + offset as f64 / rate;
            // decide by the sample's centre: float error must not push a
            // sample sitting exactly on a boundary into the previous slot
            let id = slot_of(self.mode, UtcInstant(t + 0.5 / rate));
            let left = ((id.start_s() + period - t) * rate - 0.5).ceil().max(1.0) as usize;
            let n = left.min(samples.len() - offset);
            if let Some(done) = self.feed(id, t, &samples[offset..offset + n]) {
                out = Some(done);
            }
            offset += n;
        }
        out
    }

    fn feed(&mut self, id: SlotId, t: f64, chunk: &[f32]) -> Option<(SlotId, Vec<f32>)> {
        let needed = self.needed();
        if self.current.as_ref().map(|p| p.id) != Some(id) {
            self.current = Some(Partial {
                id,
                buf: vec![0.0; needed],
                valid: t - id.start_s() <= MAX_LATE_START_S,
                done: false,
            });
        }
        let p = self.current.as_mut().expect("set above");
        if p.done {
            return None;
        }
        let rate = f64::from(SLOT_SAMPLE_RATE);
        let first = ((t - id.start_s()) * rate).round() as i64;
        for (j, &s) in chunk.iter().enumerate() {
            let k = first + j as i64;
            if (0..needed as i64).contains(&k) {
                p.buf[k as usize] = s;
            }
        }
        let end = t + chunk.len() as f64 / rate;
        // half a sample of tolerance: Unix timestamps leave f64 ~1e-7 s of precision
        if end + 0.5 / rate < id.start_s() + f64::from(decode_at_seconds(self.mode)) {
            return None;
        }
        p.done = true;
        p.valid.then(|| (id, std::mem::take(&mut p.buf)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = SLOT_SAMPLE_RATE as f64;
    const SLOT0: f64 = 1_765_000_005.0; // a multiple of 15 s

    /// Feeds `sizes` blocks starting at `start`; each sample holds its own time
    /// offset from SLOT0 in samples, so positions can be checked afterwards.
    fn feed(
        c: &mut SlotCollector,
        start: f64,
        sizes: &[usize],
        gaps: &[(usize, f64)],
    ) -> Vec<(SlotId, Vec<f32>, usize)> {
        let mut out = Vec::new();
        let mut t = start;
        for (i, &n) in sizes.iter().enumerate() {
            if let Some(&(_, gap)) = gaps.iter().find(|(at, _)| *at == i) {
                t += gap;
            }
            let base = ((t - SLOT0) * RATE).round();
            let block: Vec<f32> = (0..n).map(|k| (base + k as f64) as f32).collect();
            if let Some((id, s)) = c.push(UtcInstant(t), &block) {
                out.push((id, s, i));
            }
            t += n as f64 / RATE;
        }
        out
    }

    #[test]
    fn slot_of_aligns_to_utc() {
        assert_eq!(
            slot_of(Mode::Ft8, UtcInstant(1_765_000_007.3)).start_ms,
            1_765_000_005_000
        );
        assert_eq!(
            slot_of(Mode::Ft4, UtcInstant(1_765_000_013.0)).start_ms,
            1_765_000_012_500
        );
    }

    #[test]
    fn label_is_utc_hhmmss() {
        let id = SlotId {
            mode: Mode::Ft8,
            start_ms: 1_765_000_005_000,
        };
        assert_eq!(id.label(), "054645");
    }

    #[test]
    fn decode_points() {
        assert_eq!(decode_at_seconds(Mode::Ft8), 14.0);
        assert_eq!(decode_at_seconds(Mode::Ft4), 6.5);
    }

    #[test]
    fn collects_one_full_slot() {
        let mut c = SlotCollector::new(Mode::Ft8);
        let got = feed(&mut c, SLOT0, &[1200; 160], &[]);
        assert_eq!(got.len(), 1);
        let (id, samples, block) = &got[0];
        assert_eq!(id.start_ms, 1_765_000_005_000);
        assert_eq!(*block, 139); // the block ending exactly at 14.0 s
        assert_eq!(samples.len(), 168_000);
        assert_eq!(samples[0], 0.0);
        assert_eq!(samples[167_999], 167_999.0);
    }

    #[test]
    fn skips_partial_slot() {
        let mut c = SlotCollector::new(Mode::Ft8);
        // start 5 s into the slot, run for 30 s: only the next slot comes out
        let got = feed(&mut c, SLOT0 + 5.0, &[1200; 300], &[]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0.start_ms, 1_765_000_020_000);
        assert_eq!(got[0].1[0], 180_000.0); // 15 s after SLOT0
    }

    #[test]
    fn bursty_blocks_keep_alignment() {
        let mut c = SlotCollector::new(Mode::Ft8);
        let sizes: Vec<usize> = [300, 4800, 50, 2400, 7]
            .iter()
            .cycle()
            .take(500)
            .copied()
            .collect();
        let got = feed(&mut c, SLOT0, &sizes, &[]);
        let (_, samples, _) = &got[0];
        for k in [0usize, 1, 4799, 5150, 100_000, 167_999] {
            assert_eq!(samples[k], k as f32, "sample {k}");
        }
    }

    #[test]
    fn gap_in_audio_zero_fills() {
        let mut c = SlotCollector::new(Mode::Ft8);
        // 0.5 s hole before block 50 (at 5.0 s)
        let got = feed(&mut c, SLOT0, &[1200; 160], &[(50, 0.5)]);
        let (_, samples, _) = &got[0];
        assert_eq!(samples.len(), 168_000);
        assert_eq!(samples[59_999], 59_999.0);
        assert!(samples[60_000..66_000].iter().all(|&s| s == 0.0));
        assert_eq!(samples[66_000], 66_000.0);
    }

    #[test]
    fn block_crossing_slot_boundary_feeds_next_slot() {
        let mut c = SlotCollector::new(Mode::Ft4);
        // one 20 s block completes two FT4 slots (5.0 and 12.5 s); push()
        // returns the last one, aligned to its own start
        let got = feed(&mut c, SLOT0, &[240_000, 1200, 1200], &[]);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0.start_ms, 1_765_000_012_500);
        assert_eq!(got[0].1.len(), 78_000);
        assert_eq!(got[0].1[0], 90_000.0); // 7.5 s after SLOT0
    }
}
