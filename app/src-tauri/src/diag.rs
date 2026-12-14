//! "Copy diagnostics": everything that helps tell what went wrong, in one
//! text the operator can paste in a message. No API keys or passwords.

use std::fmt::Write;
use std::process::Command;

use crate::settings::Settings;

fn first_line(mut cmd: Command, args: &[&str]) -> String {
    cmd.args(args)
        .output()
        .ok()
        .map(|o| {
            let text = String::from_utf8_lossy(&o.stdout).to_string()
                + &String::from_utf8_lossy(&o.stderr);
            text.lines().next().unwrap_or("").trim().to_string()
        })
        .filter(|l| !l.is_empty())
        .unwrap_or_else(|| "not found".into())
}

/// A field of /etc/os-release or /proc/cpuinfo style text ("KEY=value" or "key : value").
fn field(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|l| {
        let (k, v) = l.split_once('=').or_else(|| l.split_once(':'))?;
        (k.trim() == key).then(|| v.trim().trim_matches('"').to_string())
    })
}

fn system() -> String {
    let os = std::fs::read_to_string("/etc/os-release")
        .ok()
        .and_then(|t| field(&t, "PRETTY_NAME"))
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease").unwrap_or_default();
    let cpuinfo = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let cpu = field(&cpuinfo, "model name").unwrap_or_default();
    let cores = cpuinfo
        .lines()
        .filter(|l| l.starts_with("processor"))
        .count();
    format!("{os}, kernel {}, {cpu} ({cores} threads)", kernel.trim())
}

fn devices(
    out: &mut String,
    title: &str,
    list: Result<Vec<openft_audio::InputDevice>, openft_audio::AudioError>,
) {
    let _ = writeln!(out, "\n## {title}");
    match list {
        Ok(l) => {
            for d in l {
                let tag = if d.is_virtual { " (hidden)" } else { "" };
                let _ = writeln!(out, "- {} | {}{tag}", d.name, d.id);
            }
        }
        Err(e) => {
            let _ = writeln!(out, "- error: {e}");
        }
    }
}

/// The whole report. `ui` is what the screen knows (WebKit version, timings).
pub fn report(settings: &Settings, ui: &str) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "# openft {} diagnostics", env!("CARGO_PKG_VERSION"));
    let _ = writeln!(out, "system: {}", system());
    let _ = writeln!(
        out,
        "rigctld: {}",
        first_line(openft_rig::hamlib("rigctld"), &["--version"])
    );
    let _ = writeln!(out, "screen: {ui}");

    let _ = writeln!(out, "\n## Station");
    let _ = writeln!(out, "callsign {} grid {}", settings.callsign, settings.grid);
    for r in &settings.radios {
        let active = if r.id == settings.active {
            " (in use)"
        } else {
            ""
        };
        let _ = writeln!(
            out,
            "- radio \"{}\"{active}: in {} | out {} | CAT model {} port {} baud {} PTT {:?}",
            r.name, r.input, r.output, r.rig.model, r.rig.port, r.rig.baud, r.rig.ptt
        );
    }

    devices(&mut out, "Audio inputs", openft_audio::list_inputs(true));
    devices(&mut out, "Audio outputs", openft_audio::list_outputs(true));
    let _ = writeln!(out, "\n## Serial ports");
    for p in openft_rig::ports() {
        let _ = writeln!(out, "- {} | {}", p.path, p.name);
    }

    let _ = writeln!(out, "\n## Log (last lines)\n{}", crate::applog::tail(300));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_are_read_from_os_release_and_cpuinfo() {
        assert_eq!(
            field(
                "NAME=\"Zorin OS\"\nPRETTY_NAME=\"Zorin OS 17.3\"\n",
                "PRETTY_NAME"
            )
            .as_deref(),
            Some("Zorin OS 17.3")
        );
        assert_eq!(
            field(
                "processor\t: 0\nmodel name\t: Intel(R) Core(TM) i5-3470\n",
                "model name"
            )
            .as_deref(),
            Some("Intel(R) Core(TM) i5-3470")
        );
        assert_eq!(field("A=1\n", "B"), None);
    }

    #[test]
    fn the_report_carries_no_api_key() {
        let mut s = Settings::default();
        s.omlog.key = "omlog_secret".into();
        assert!(!report(&s, "test").contains("omlog_secret"));
    }
}
