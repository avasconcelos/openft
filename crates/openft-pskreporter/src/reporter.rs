//! What to report, and when.

use std::collections::HashMap;

use crate::ipfix::{packet, record, Receiver, Spot};

/// At most one datagram this often (seconds), unless it is full.
const EVERY_S: u64 = 300;
/// The same station on the same frequency band and mode, at most this often.
const REPEAT_S: u64 = 300;
/// Templates go in the first datagrams and then this often.
const TEMPLATES_EVERY_S: u64 = 3600;
const FIRST_WITH_TEMPLATES: u32 = 3;
/// Spot bytes that fill a datagram, staying well under a 1500-byte MTU.
const FULL_BYTES: usize = 1200;

/// Collects spots and hands out datagrams when the rules allow.
#[derive(Debug)]
pub struct Reporter {
    domain: u32,
    /// Seconds added to every wait, so many stations never send in step.
    jitter_s: u64,
    queue: Vec<Spot>,
    /// Last report time per (call, band key, mode).
    seen: HashMap<(String, u32, String), u64>,
    next_s: u64,
    templates_s: Option<u64>,
    sent_packets: u32,
    sent_spots: u32,
}

impl Reporter {
    /// `start_s` is now; `random` seeds the domain id and the jitter.
    pub fn new(start_s: u64, random: u32) -> Self {
        let jitter_s = u64::from(random % 30);
        Reporter {
            domain: random,
            jitter_s,
            queue: Vec::new(),
            seen: HashMap::new(),
            next_s: start_s + EVERY_S + jitter_s,
            templates_s: None,
            sent_packets: 0,
            sent_spots: 0,
        }
    }

    /// Queues a spot unless the station was reported (or queued) lately.
    pub fn add(&mut self, spot: Spot, now_s: u64) {
        // one band: spots within 1 MHz share it, a band change reports again
        let key = (
            spot.callsign.to_ascii_uppercase(),
            spot.freq_hz / 1_000_000,
            spot.mode.clone(),
        );
        if self.seen.get(&key).is_some_and(|&t| now_s < t + REPEAT_S) {
            return;
        }
        self.seen.insert(key, now_s);
        self.queue.push(spot);
    }

    /// Spots waiting for the next datagram.
    pub fn queued(&self) -> usize {
        self.queue.len()
    }

    /// Spots sent so far.
    pub fn sent(&self) -> u32 {
        self.sent_spots
    }

    /// The datagram to send now, if it is time (or the queue is full).
    pub fn due(&mut self, now_s: u64, rx: &Receiver) -> Option<Vec<u8>> {
        let bytes: usize = self.queue.iter().map(|s| record(s).len()).sum();
        if self.queue.is_empty() || (now_s < self.next_s && bytes < FULL_BYTES) {
            return None;
        }
        self.seen.retain(|_, t| now_s < *t + REPEAT_S);
        let mut take = 0;
        let mut size = 0;
        for s in &self.queue {
            size += record(s).len();
            if take > 0 && size > FULL_BYTES {
                break;
            }
            take += 1;
        }
        let spots: Vec<Spot> = self.queue.drain(..take).collect();
        let templates = self.sent_packets < FIRST_WITH_TEMPLATES
            || self
                .templates_s
                .is_none_or(|t| now_s >= t + TEMPLATES_EVERY_S);
        if templates && self.sent_packets >= FIRST_WITH_TEMPLATES - 1 {
            self.templates_s = Some(now_s);
        }
        let p = packet(
            self.sent_spots,
            self.domain,
            now_s as u32,
            rx,
            &spots,
            templates,
        );
        self.sent_packets += 1;
        self.sent_spots += spots.len() as u32;
        self.next_s = now_s + EVERY_S + self.jitter_s;
        Some(p)
    }
}

/// The station that sent `message` and its grid, for a spot; `None` for
/// messages that name no real callsign (free text, hashed calls).
pub fn sender(message: &str) -> Option<(String, String)> {
    let is_grid = |w: &str| {
        let b = w.as_bytes();
        w != "RR73"
            && b.len() == 4
            && b[..2].iter().all(|c| (b'A'..=b'R').contains(c))
            && b[2..].iter().all(u8::is_ascii_digit)
    };
    let w: Vec<&str> = message.split_whitespace().collect();
    let call = match w.as_slice() {
        ["CQ", _target, call, last] if is_grid(last) => call,
        ["CQ", call, last] if is_grid(last) => call,
        ["CQ", _target, call] => call,
        ["CQ", call] => call,
        [_, from, ..] => from,
        _ => return None,
    };
    let ok = (3..=12).contains(&call.len())
        && call
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'/')
        && call.bytes().any(|c| c.is_ascii_digit())
        && call.bytes().any(|c| c.is_ascii_uppercase());
    let grid = match w.last() {
        Some(g) if w.len() >= 3 && is_grid(g) => g.to_string(),
        _ => String::new(),
    };
    ok.then(|| (call.to_string(), grid))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rx() -> Receiver {
        Receiver {
            callsign: "PY4KS".into(),
            locator: "GH80AC".into(),
            software: "openft".into(),
        }
    }
    fn spot(call: &str, freq_hz: u32) -> Spot {
        Spot {
            callsign: call.into(),
            freq_hz,
            snr: -10,
            mode: "FT8".into(),
            locator: String::new(),
            time_s: 0,
        }
    }
    fn has_templates(p: &[u8]) -> bool {
        p[16..18] == [0, 3]
    }

    #[test]
    fn waits_five_minutes_before_sending() {
        let mut r = Reporter::new(1000, 0);
        r.add(spot("K1ABC", 14_075_000), 1000);
        assert!(r.due(1000 + 299, &rx()).is_none());
        assert!(r.due(1000 + 300, &rx()).is_some());
        assert_eq!(r.queued(), 0);
        assert_eq!(r.sent(), 1);
    }

    #[test]
    fn jitter_delays_every_send_the_same_amount() {
        let mut r = Reporter::new(0, 17);
        r.add(spot("K1ABC", 14_075_000), 0);
        assert!(r.due(316, &rx()).is_none());
        assert!(r.due(317, &rx()).is_some());
    }

    #[test]
    fn nothing_queued_sends_nothing() {
        let mut r = Reporter::new(0, 0);
        assert!(r.due(10_000, &rx()).is_none());
    }

    #[test]
    fn a_station_is_reported_once_per_five_minutes_per_band() {
        let mut r = Reporter::new(0, 0);
        r.add(spot("K1ABC", 14_075_000), 0);
        r.add(spot("k1abc", 14_075_400), 15); // same band: skipped
        r.add(spot("K1ABC", 21_075_000), 30); // another band: kept
        assert_eq!(r.queued(), 2);
        r.due(300, &rx());
        r.add(spot("K1ABC", 14_075_000), 299 + 1); // five minutes later: kept
        assert_eq!(r.queued(), 1);
    }

    #[test]
    fn templates_go_in_the_first_three_datagrams_then_hourly() {
        let mut r = Reporter::new(0, 0);
        let mut t = 0;
        let mut with = Vec::new();
        for i in 0..16 {
            t += 300;
            r.add(spot(&format!("K{i}ABC"), 14_075_000), t);
            with.push(has_templates(&r.due(t, &rx()).unwrap()));
        }
        assert_eq!(&with[..4], &[true, true, true, false]);
        // the third went at t=900: the next ones at t=4500 (index 14)
        assert_eq!(with.iter().filter(|&&w| w).count(), 4);
        assert!(with[14]);
    }

    #[test]
    fn a_full_queue_goes_out_early_and_in_parts() {
        let mut r = Reporter::new(0, 0);
        for i in 0..150 {
            r.add(spot(&format!("K{i}ABC"), 14_075_000), 10);
        }
        let p = r.due(10, &rx()).expect("full: sends at once");
        assert!(p.len() < 1400);
        assert!(r.queued() > 0);
        assert_eq!(r.sent() as usize + r.queued(), 150);
    }

    #[test]
    fn the_sequence_counts_spots_sent_before() {
        let mut r = Reporter::new(0, 0);
        r.add(spot("K1ABC", 14_075_000), 0);
        r.add(spot("K2ABC", 14_075_000), 0);
        r.due(300, &rx());
        r.add(spot("K3ABC", 14_075_000), 300);
        let p = r.due(600, &rx()).unwrap();
        assert_eq!(&p[8..12], &[0, 0, 0, 2]);
    }

    #[test]
    fn sender_takes_the_caller_and_its_grid() {
        assert_eq!(
            sender("CQ K1ABC FN42"),
            Some(("K1ABC".into(), "FN42".into()))
        );
        assert_eq!(
            sender("CQ DX K1ABC FN42"),
            Some(("K1ABC".into(), "FN42".into()))
        );
        assert_eq!(
            sender("PY4KS K1ABC FN42"),
            Some(("K1ABC".into(), "FN42".into()))
        );
        assert_eq!(
            sender("PY4KS K1ABC -12"),
            Some(("K1ABC".into(), String::new()))
        );
        assert_eq!(
            sender("PY4KS K1ABC RR73"),
            Some(("K1ABC".into(), String::new()))
        );
        assert_eq!(
            sender("CQ PY2AAA/P"),
            Some(("PY2AAA/P".into(), String::new()))
        );
    }

    #[test]
    fn sender_skips_free_text_and_hashed_calls() {
        assert_eq!(sender("TNX FER QSO"), None);
        assert_eq!(sender("PY4KS <...> RR73"), None);
        assert_eq!(sender("K1ABC <PY2AAA> -10"), None);
        assert_eq!(sender("HELLO"), None);
    }
}
