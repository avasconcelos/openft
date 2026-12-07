//! openft's own log: what happened with the radio, the audio and the
//! transmitter, so a problem can be seen afterwards ("Copy diagnostics").
//! One line per event, UTC time first; the file is rotated at 1 MB.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_BYTES: u64 = 1 << 20;

struct Log {
    path: PathBuf,
    file: File,
}

static LOG: Mutex<Option<Log>> = Mutex::new(None);

/// Starts writing to `dir`/openft.log.
pub fn init(dir: &Path) {
    let _ = std::fs::create_dir_all(dir);
    let path = dir.join("openft.log");
    if let Ok(file) = OpenOptions::new().create(true).append(true).open(&path) {
        *LOG.lock().unwrap_or_else(|e| e.into_inner()) = Some(Log { path, file });
    }
}

/// "2026-12-06 12:00:14.062" in UTC.
fn stamp(ms: i64) -> String {
    let (d, t) = crate::log::date_time(ms);
    format!(
        "{}-{}-{} {}:{}:{}.{:03}",
        &d[0..4],
        &d[4..6],
        &d[6..8],
        &t[0..2],
        &t[2..4],
        &t[4..6],
        ms.rem_euclid(1000)
    )
}

fn now_ms() -> i64 {
    (crate::tx::now_s() * 1000.0) as i64
}

/// One line: `area` says where it comes from ("tx", "ptt", "audio"...).
pub fn line(area: &str, msg: &str) {
    let text = format!("{} {area:<6} {msg}\n", stamp(now_ms()));
    let mut g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let Some(log) = g.as_mut() else { return };
    if log.file.metadata().map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
        let old = log.path.with_extension("log.1");
        let _ = std::fs::rename(&log.path, old);
        if let Ok(f) = OpenOptions::new().create(true).append(true).open(&log.path) {
            log.file = f;
        }
    }
    let _ = log.file.write_all(text.as_bytes());
}

/// The text of a panic.
fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "(no message)".into())
}

/// A panic in any thread (the audio, the radio…) goes to the log, with where
/// it happened, so "Copy diagnostics" shows it; then the usual report.
pub fn log_panics() {
    let usual = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let at = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()))
            .unwrap_or_default();
        line(
            "panic",
            &format!(
                "in {} at {at}: {}",
                thread.name().unwrap_or("a thread"),
                panic_message(info.payload())
            ),
        );
        usual(info);
    }));
}

/// The last `n` lines, oldest first.
pub fn tail(n: usize) -> String {
    let path = LOG
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|l| l.path.clone());
    let Some(path) = path else {
        return String::new();
    };
    let text = std::fs::read_to_string(path).unwrap_or_default();
    last_lines(&text, n)
}

fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_panic_message_is_read_from_str_and_string() {
        let a: Box<dyn std::any::Any + Send> = Box::new("boom");
        let b: Box<dyn std::any::Any + Send> = Box::new(String::from("bang 2"));
        let c: Box<dyn std::any::Any + Send> = Box::new(42);
        assert_eq!(panic_message(a.as_ref()), "boom");
        assert_eq!(panic_message(b.as_ref()), "bang 2");
        assert_eq!(panic_message(c.as_ref()), "(no message)");
    }

    #[test]
    fn lines_are_stamped_in_utc_to_the_millisecond() {
        assert_eq!(stamp(1_700_000_015_062), "2023-11-14 22:13:35.062");
    }

    #[test]
    fn the_tail_is_the_last_lines_in_order() {
        assert_eq!(last_lines("a\nb\nc\n", 2), "b\nc");
        assert_eq!(last_lines("a\n", 5), "a");
        assert_eq!(last_lines("", 5), "");
    }
}
