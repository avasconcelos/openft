//! rigctld processes openft started and could not close (a crash, a forced
//! kill, a logout): they would hold the radio's port at the next start. Each
//! one openft starts is written down, and at the next start those still
//! running, and not openft's own, are closed without asking: they are ours.

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static LIST: Mutex<Option<PathBuf>> = Mutex::new(None);

/// "pid port" per line.
fn parse(text: &str) -> Vec<(u32, u16)> {
    text.lines()
        .filter_map(|l| {
            let mut w = l.split_whitespace();
            Some((w.next()?.parse().ok()?, w.next()?.parse().ok()?))
        })
        .collect()
}

/// Whether a command line (NUL-separated) is a rigctld listening on `port`,
/// so a pid reused by another program is never closed.
fn is_ours(cmdline: &str, port: u16) -> bool {
    let args: Vec<&str> = cmdline.split('\0').collect();
    let named = args
        .first()
        .and_then(|a| Path::new(a).file_name())
        .is_some_and(|n| n == "rigctld");
    let port = port.to_string();
    named && args.windows(2).any(|w| w[0] == "-t" && w[1] == port)
}

/// Closes the rigctld left by an earlier openft listed in `list`, then
/// starts a new list there. Returns the pids closed.
pub fn reap(list: &Path) -> Vec<u32> {
    let found = std::fs::read_to_string(list).unwrap_or_default();
    let _ = std::fs::remove_file(list);
    *LIST.lock().unwrap_or_else(|e| e.into_inner()) = Some(list.to_path_buf());
    let me = std::process::id();
    let left: Vec<crate::others::Other> = parse(&found)
        .into_iter()
        .filter(|&(pid, port)| {
            let read = |what: &str| {
                std::fs::read_to_string(format!("/proc/{pid}/{what}")).unwrap_or_default()
            };
            is_ours(&read("cmdline"), port) && crate::others::parent_of(&read("stat")) != Some(me)
        })
        .map(|(pid, _)| crate::others::Other {
            pid,
            name: "rigctld".into(),
        })
        .collect();
    if !left.is_empty() {
        crate::others::stop(&left);
        crate::applog::line(
            "start",
            &format!("closed {} rigctld left by an earlier openft", left.len()),
        );
    }
    left.iter().map(|o| o.pid).collect()
}

/// Writes down a rigctld openft started.
pub fn remember(pid: u32, port: u16) {
    let Some(path) = LIST.lock().unwrap_or_else(|e| e.into_inner()).clone() else {
        return;
    };
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{pid} {port}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_list() {
        assert_eq!(
            parse("123 4532\n\nbad\n456 7000\n"),
            vec![(123, 4532), (456, 7000)]
        );
    }

    #[test]
    fn knows_its_own_rigctld_by_name_and_port() {
        let ours = [
            "/usr/bin/rigctld",
            "-m",
            "3088",
            "-r",
            "/dev/ttyUSB0",
            "-s",
            "19200",
            "-T",
            "127.0.0.1",
            "-t",
            "4532",
            "",
        ]
        .join("\0");
        assert!(is_ours(&ours, 4532));
        assert!(!is_ours(&ours, 4533));
        assert!(!is_ours(&["/usr/bin/flrig", "-t", "4532"].join("\0"), 4532));
        assert!(!is_ours("", 4532));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn closes_a_leftover_but_not_its_own_child() {
        let dir = std::env::temp_dir().join(format!("openft-leftovers-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let list = dir.join("rigctld.pids");
        // a detached "rigctld" (its parent exits at once), as after a crash
        let out = std::process::Command::new("bash")
            .args([
                "-c",
                "( exec -a rigctld bash -c 'sleep 30; :' -t 4999 ) >/dev/null 2>&1 & echo $!",
            ])
            .output()
            .unwrap();
        let leftover: u32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        let mut own = std::process::Command::new("bash")
            .args(["-c", "exec -a rigctld bash -c 'sleep 30; :' -t 4998"])
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        std::fs::write(&list, format!("{leftover} 4999\n{} 4998\n", own.id())).unwrap();
        let closed = reap(&list);
        assert_eq!(closed, vec![leftover]);
        assert!(!std::path::Path::new(&format!("/proc/{leftover}")).exists());
        assert!(own.try_wait().unwrap().is_none(), "its own child stays");
        // a new list starts (other tests may already write to it)
        let now = std::fs::read_to_string(&list).unwrap_or_default();
        assert!(!now.contains(" 4999") && !now.contains(" 4998"));
        *LIST.lock().unwrap() = None;
        let _ = own.kill();
        let _ = own.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
