//! How much memory openft takes, for the app log.
//!
//! PSS (proportional set size), so libraries shared between openft and its
//! WebKit processes are not counted twice. Read from /proc, so Linux only.

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// openft's memory, in MB, by process kind.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Snapshot {
    pub openft_mb: u64,
    /// The screen (WebKitWebProcess).
    pub webview_mb: u64,
    pub network_mb: u64,
    pub rigctld_mb: u64,
}

/// The "Pss:" line of a /proc/<pid>/smaps_rollup, in kB.
pub fn pss_kb(smaps_rollup: &str) -> Option<u64> {
    smaps_rollup
        .lines()
        .find_map(|l| l.strip_prefix("Pss:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

#[cfg(target_os = "linux")]
pub fn snapshot() -> Snapshot {
    let pss = |pid: &str| {
        std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup"))
            .ok()
            .and_then(|t| pss_kb(&t))
            .unwrap_or(0)
    };
    let me = std::process::id();
    let mut kb = Snapshot {
        openft_mb: pss("self"),
        ..Default::default()
    };
    let dirs = std::fs::read_dir("/proc").into_iter().flatten().flatten();
    for d in dirs {
        let pid = d.file_name().to_string_lossy().into_owned();
        if !pid.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap_or_default();
        if crate::others::parent_of(&stat) != Some(me) {
            continue;
        }
        let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default();
        // comm is cut at 15 characters: "WebKitWebProces", "WebKitNetworkPr"
        let slot = match comm.trim() {
            c if c.starts_with("WebKitWebProc") => &mut kb.webview_mb,
            c if c.starts_with("WebKitNetwork") => &mut kb.network_mb,
            "rigctld" => &mut kb.rigctld_mb,
            _ => continue,
        };
        *slot += pss(&pid);
    }
    Snapshot {
        openft_mb: kb.openft_mb / 1024,
        webview_mb: kb.webview_mb / 1024,
        network_mb: kb.network_mb / 1024,
        rigctld_mb: kb.rigctld_mb / 1024,
    }
}

#[cfg(not(target_os = "linux"))]
pub fn snapshot() -> Snapshot {
    Snapshot::default()
}

static STARTED: OnceLock<Instant> = OnceLock::new();

/// Marks the start of the process; call first thing in main.
pub fn started() {
    STARTED.get_or_init(Instant::now);
}

/// Milliseconds since `started`.
pub fn since_start_ms() -> u128 {
    STARTED.get_or_init(Instant::now).elapsed().as_millis()
}

fn log_now() {
    let s = snapshot();
    crate::applog::line(
        "mem",
        &format!(
            "openft {} MB, webview {} MB, network {} MB, rigctld {} MB",
            s.openft_mb, s.webview_mb, s.network_mb, s.rigctld_mb
        ),
    );
}

/// Writes the memory to the app log now and every 10 minutes: cheap, and it
/// shows growth in a report from someone without the measuring script.
pub fn start_logging() {
    if !cfg!(target_os = "linux") {
        return;
    }
    std::thread::spawn(|| loop {
        log_now();
        std::thread::sleep(Duration::from_secs(600));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_pss_from_smaps_rollup() {
        let text = "55d0-7ffe ---p 00000000 00:00 0 [rollup]\nRss:              445116 kB\nPss:              201234 kB\nPss_Anon:         137000 kB\n";
        assert_eq!(pss_kb(text), Some(201234));
        assert_eq!(pss_kb(""), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn own_process_has_memory() {
        assert!(snapshot().openft_mb > 0);
    }
}
