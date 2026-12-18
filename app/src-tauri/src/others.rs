//! Other programs in the way of the radio: whatever holds its serial port
//! (a rigctld left by another program, MSHV, WSJT-X, flrig…), and
//! om-ingestion, whose radio switcher runs `killall rigctld` and would take
//! openft's down with it. openft lists them, and closes them once the person
//! agrees, so starting it is always safe.
//!
//! Only the person's own processes, never openft's own (or its rigctld), and
//! only on Linux, where /proc tells who holds what.

// elsewhere only the empty stand-ins below are used
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::path::{Path, PathBuf};

/// A program openft stopped.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Other {
    pub pid: u32,
    pub name: String,
}

/// The parent pid in a /proc/<pid>/stat line ("pid (name) state ppid ...").
pub(crate) fn parent_of(stat: &str) -> Option<u32> {
    // the name may hold spaces and parentheses: read after the last ')'
    let rest = &stat[stat.rfind(')')? + 1..];
    rest.split_whitespace().nth(1)?.parse().ok()
}

/// Whether a command line (NUL-separated, as in /proc/<pid>/cmdline) is om-ingestion
/// itself: its own launcher, or Java running its jar or main class. Only the
/// program counts, never something that merely names its folder (an editor,
/// a terminal, a coding assistant working on its source).
fn is_ingestion(cmdline: &str) -> bool {
    let args: Vec<String> = cmdline
        .split('\0')
        .filter(|a| !a.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    let file = |a: &str| -> String {
        Path::new(a)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let Some(program) = args.first().map(|a| file(a)) else {
        return false;
    };
    if program.starts_with("om-ingestion") {
        return true;
    }
    let java = program == "java" || program == "javaw" || program == "java.exe";
    java && args[1..].iter().any(|a| {
        a == "br.coxacloud.om.ingestion.ingestionapp"
            || a.split([':', ';']).any(|p| {
                let f = file(p);
                f.starts_with("om-ingestion") && f.ends_with(".jar")
            })
    })
}

/// The program's name for the person: the file name of its first argument.
fn name_of(cmdline: &str, comm: &str) -> String {
    if is_ingestion(cmdline) {
        return "om-ingestion".into();
    }
    cmdline
        .split('\0')
        .next()
        .and_then(|a| Path::new(a).file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| comm.trim().to_string())
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use std::os::unix::fs::MetadataExt;
    use std::time::{Duration, Instant};

    fn read(pid: u32, what: &str) -> String {
        std::fs::read_to_string(format!("/proc/{pid}/{what}")).unwrap_or_default()
    }

    fn pids() -> Vec<u32> {
        std::fs::read_dir("/proc")
            .map(|d| {
                d.flatten()
                    .filter_map(|e| e.file_name().to_str()?.parse().ok())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The person's own processes, leaving out openft and everything it started.
    fn candidates() -> Vec<u32> {
        let me = std::process::id();
        let uid = std::fs::metadata("/proc/self").map(|m| m.uid()).ok();
        let mine = |pid: u32| {
            let mut p = pid;
            for _ in 0..64 {
                if p == me {
                    return true;
                }
                match parent_of(&read(p, "stat")) {
                    Some(parent) if parent > 1 => p = parent,
                    _ => return false,
                }
            }
            false
        };
        pids()
            .into_iter()
            .filter(|&p| {
                std::fs::metadata(format!("/proc/{p}"))
                    .map(|m| Some(m.uid()) == uid)
                    .unwrap_or(false)
            })
            .filter(|&p| !mine(p))
            .collect()
    }

    fn other(pid: u32) -> Other {
        let cmdline = read(pid, "cmdline");
        Other {
            pid,
            name: name_of(&cmdline, &read(pid, "comm")),
        }
    }

    /// Processes holding `device` open (followed through its links, e.g. by-id).
    pub fn holding(device: &str) -> Vec<Other> {
        let Ok(tty) = std::fs::canonicalize(device) else {
            return Vec::new();
        };
        candidates()
            .into_iter()
            .filter(|&pid| {
                std::fs::read_dir(format!("/proc/{pid}/fd"))
                    .map(|d| {
                        d.flatten()
                            .any(|fd| std::fs::read_link(fd.path()).ok() == Some(tty.clone()))
                    })
                    .unwrap_or(false)
            })
            .map(other)
            .collect()
    }

    /// om-ingestion, when it runs.
    pub fn ingestion() -> Vec<Other> {
        candidates()
            .into_iter()
            .filter(|&pid| is_ingestion(&read(pid, "cmdline")))
            .map(other)
            .collect()
    }

    fn alive(pid: u32) -> bool {
        Path::new(&format!("/proc/{pid}")).exists()
    }

    fn signal(pid: u32, sig: &str) {
        let _ = std::process::Command::new("kill")
            .args([sig, &pid.to_string()])
            .status();
    }

    /// Asks each to close (TERM), and forces the ones still there after 2 s (KILL).
    pub fn stop(list: &[Other]) {
        for o in list {
            signal(o.pid, "-TERM");
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && list.iter().any(|o| alive(o.pid)) {
            std::thread::sleep(Duration::from_millis(100));
        }
        for o in list.iter().filter(|o| alive(o.pid)) {
            signal(o.pid, "-KILL");
        }
    }
}

/// What is in the way of the radio on serial `device` ("" = of every serial
/// port, while looking for the radio), and om-ingestion. Nothing is stopped:
/// the person is asked first.
#[cfg(target_os = "linux")]
pub fn in_the_way(device: &str) -> Vec<Other> {
    let mut list = linux::ingestion();
    let devices: Vec<String> = if device.is_empty() {
        openft_rig::ports().into_iter().map(|p| p.path).collect()
    } else if is_serial(device) {
        vec![device.to_string()]
    } else {
        Vec::new()
    };
    for d in devices {
        for o in linux::holding(&d) {
            if !list.iter().any(|x| x.pid == o.pid) {
                list.push(o);
            }
        }
    }
    list
}

#[cfg(not(target_os = "linux"))]
pub fn in_the_way(_device: &str) -> Vec<Other> {
    Vec::new()
}

/// Closes them: asks each to close, then forces the ones still there after 2 s.
#[cfg(target_os = "linux")]
pub fn stop(list: &[Other]) {
    linux::stop(list)
}

#[cfg(not(target_os = "linux"))]
pub fn stop(_list: &[Other]) {}

/// A serial device path, not "host:port" of a running rigctld.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn is_serial(device: &str) -> bool {
    device.starts_with('/') && PathBuf::from(device).exists()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_parent_even_with_odd_names() {
        assert_eq!(parent_of("1234 (rigctld) S 999 1234 1234 0 -1"), Some(999));
        assert_eq!(parent_of("77 (MSHV (x) 2) S 12 77 77"), Some(12));
        assert_eq!(parent_of(""), None);
    }

    #[test]
    fn names_programs_the_way_people_know_them() {
        assert_eq!(
            name_of(
                &["/usr/bin/rigctld", "-m", "3073", "-r", "/dev/ttyUSB0"].join("\0"),
                "rigctld"
            ),
            "rigctld"
        );
        assert_eq!(
            name_of("./MSHV_2763_x86_64\0", "MSHV_2763_x86_6"),
            "MSHV_2763_x86_64"
        );
        assert_eq!(
            name_of(
                "java\0-jar\0/opt/om-ingestion/om-ingestion-service.jar\0",
                "java"
            ),
            "om-ingestion"
        );
        assert_eq!(name_of("", "flrig\n"), "flrig");
    }

    #[test]
    fn only_om_ingestion_itself_is_om_ingestion() {
        for yes in [
            "java\0-jar\0/opt/om-ingestion/om-ingestion-service.jar\0",
            "/usr/bin/java\0-Xmx256m\0-jar\0/home/x/om-ingestion-service-1.4.jar\0",
            "java\0-cp\0/opt/lib/a.jar:/opt/om-ingestion-service.jar\0br.coxacloud.om.ingestion.IngestionApp\0",
            "/opt/om-ingestion/bin/om-ingestion\0",
        ] {
            assert!(is_ingestion(yes), "{yes}");
        }
        for no in [
            // a coding assistant working on its source must never be closed
            "/home/x/.vscode/extensions/claude\0--add-dir=/home/x/om-solution/om-ingestion-service\0",
            "code\0/home/x/Projects/om-solution/om-ingestion-service\0",
            "vim\0om-ingestion-service.jar\0",
            "bash\0-c\0cd om-ingestion-service && ./gradlew run\0",
            "",
        ] {
            assert!(!is_ingestion(no), "{no}");
        }
    }

    #[test]
    fn a_network_rigctld_is_not_a_serial_port() {
        assert!(!is_serial("localhost:4532"));
        assert!(!is_serial(""));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn finds_a_program_of_someone_else_holding_the_device_and_closes_it() {
        let f = std::env::temp_dir().join(format!("openft-held-{}", std::process::id()));
        std::fs::write(&f, "").unwrap();
        // detached, so it is not one of ours
        std::process::Command::new("sh")
            .args(["-c", &format!("(exec sleep 30 < '{}' &)", f.display())])
            .status()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        let held = linux::holding(f.to_str().unwrap());
        assert_eq!(
            held.iter().map(|o| o.name.as_str()).collect::<Vec<_>>(),
            ["sleep"]
        );
        stop(&held);
        assert!(linux::holding(f.to_str().unwrap()).is_empty());
        let _ = std::fs::remove_file(&f);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn never_lists_its_own_children() {
        let f = std::env::temp_dir().join(format!("openft-own-{}", std::process::id()));
        std::fs::write(&f, "").unwrap();
        let mut child = std::process::Command::new("sleep")
            .arg("30")
            .stdin(std::fs::File::open(&f).unwrap())
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(linux::holding(f.to_str().unwrap()).is_empty());
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_file(&f);
    }
}
