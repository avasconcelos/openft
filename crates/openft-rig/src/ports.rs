//! Serial ports a radio can be on, with names a person recognises.

/// A serial port.
#[derive(Debug, Clone, PartialEq)]
pub struct Port {
    /// What to open. On Linux a /dev/serial/by-id path, which stays the
    /// same when the cable moves to another USB socket.
    pub path: String,
    /// Readable name, e.g. "FTDI USB Serial".
    pub name: String,
    /// The USB socket it is on (see `openft_core::usb`), when known.
    pub usb: Option<String>,
}

/// Symbolic links directly in `dir` that lead to a USB serial port
/// (ttyUSB*, ttyACM*), as udev rules create them, whatever their name:
/// (link name, the port it leads to).
// only Linux has udev
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn links_in(dir: &std::path::Path) -> Vec<(String, std::path::PathBuf)> {
    let mut out: Vec<(String, std::path::PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_symlink()).unwrap_or(false))
        .filter_map(|e| {
            let target = std::fs::canonicalize(e.path()).ok()?;
            let file = target.file_name()?.to_string_lossy().to_string();
            (file.starts_with("ttyUSB") || file.starts_with("ttyACM"))
                .then(|| (e.file_name().to_string_lossy().to_string(), target))
        })
        .collect();
    out.sort();
    out
}

/// USB socket of each serial device, from /dev/serial/by-path.
#[cfg(target_os = "linux")]
fn usb_of_ttys() -> std::collections::HashMap<std::path::PathBuf, String> {
    std::fs::read_dir("/dev/serial/by-path")
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let port = openft_core::usb::parse(&e.file_name().to_string_lossy())?;
            Some((std::fs::canonicalize(e.path()).ok()?, port.key()))
        })
        .collect()
}

/// "usb-FTDI_USB__-__Serial-if00-port0" -> "FTDI USB Serial".
// only Linux has /dev/serial/by-id names to tidy
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn pretty(by_id: &str) -> String {
    let s = by_id.strip_prefix("usb-").unwrap_or(by_id);
    let s = s.split("-if").next().unwrap_or(s);
    let words: Vec<&str> = s.split(['_', '-']).filter(|w| !w.is_empty()).collect();
    // drop a trailing serial number (long hex/digit word)
    let keep = match words.last() {
        Some(w) if words.len() > 1 && w.len() >= 6 && w.chars().all(|c| c.is_ascii_hexdigit()) => {
            words.len() - 1
        }
        _ => words.len(),
    };
    words[..keep].join(" ")
}

#[cfg(target_os = "linux")]
pub fn ports() -> Vec<Port> {
    let usb = usb_of_ttys();
    let mut out: Vec<Port> = std::fs::read_dir("/dev/serial/by-id")
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| {
            let id = e.file_name().to_string_lossy().to_string();
            let dev = std::fs::canonicalize(e.path()).unwrap_or_default();
            Port {
                path: e.path().display().to_string(),
                name: format!(
                    "{} ({})",
                    pretty(&id),
                    dev.display().to_string().trim_start_matches("/dev/")
                ),
                usb: usb.get(&dev).cloned(),
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    // names the user gave in udev rules come first: they say which radio it is
    let links = links_in(std::path::Path::new("/dev"))
        .into_iter()
        .map(|(link, dev)| Port {
            path: format!("/dev/{link}"),
            name: format!(
                "{link} ({})",
                dev.display().to_string().trim_start_matches("/dev/")
            ),
            usb: usb.get(&dev).cloned(),
        });
    links.chain(out).collect()
}

#[cfg(not(target_os = "linux"))]
pub fn ports() -> Vec<Port> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| Port {
            name: p.port_name.clone(),
            path: p.port_name,
            usb: None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::pretty;

    #[cfg(unix)]
    #[test]
    fn any_udev_link_to_a_serial_port_is_found_whatever_its_name() {
        use super::links_in;
        let d = std::env::temp_dir().join(format!("openft-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::write(d.join("ttyUSB3"), "").unwrap();
        std::fs::write(d.join("ttyACM0"), "").unwrap();
        std::fs::write(d.join("sda"), "").unwrap();
        std::os::unix::fs::symlink("ttyUSB3", d.join("my_rig")).unwrap();
        std::os::unix::fs::symlink("ttyACM0", d.join("other")).unwrap();
        std::os::unix::fs::symlink("sda", d.join("disk_link")).unwrap();
        let names: Vec<String> = links_in(&d).into_iter().map(|(n, _)| n).collect();
        std::fs::remove_dir_all(&d).unwrap();
        assert_eq!(names, vec!["my_rig".to_string(), "other".to_string()]);
    }

    #[test]
    fn readable_port_names() {
        assert_eq!(
            pretty("usb-FTDI_USB__-__Serial-if00-port0"),
            "FTDI USB Serial"
        );
        assert_eq!(
            pretty("usb-Silicon_Labs_CP2102_USB_to_UART_Bridge_Controller_0001-if00-port0"),
            "Silicon Labs CP2102 USB to UART Bridge Controller 0001"
        );
        assert_eq!(pretty("usb-1a86_USB_Serial-if00-port0"), "1a86 USB Serial");
        assert_eq!(
            pretty("usb-Prolific_Technology_Inc._USB-Serial_Controller_D-if00-port0"),
            "Prolific Technology Inc. USB Serial Controller D"
        );
    }
}
