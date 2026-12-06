//! Serial ports a radio can be on, with names a person recognises.

/// A serial port.
#[derive(Debug, Clone, PartialEq)]
pub struct Port {
    /// What to open. On Linux a /dev/serial/by-id path, which stays the
    /// same when the cable moves to another USB socket.
    pub path: String,
    /// Readable name, e.g. "FTDI USB Serial".
    pub name: String,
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
    let mut out: Vec<Port> = std::fs::read_dir("/dev/serial/by-id")
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| {
            let id = e.file_name().to_string_lossy().to_string();
            let dev = std::fs::canonicalize(e.path())
                .map(|p| p.display().to_string())
                .unwrap_or_default();
            Port {
                path: e.path().display().to_string(),
                name: format!("{} ({})", pretty(&id), dev.trim_start_matches("/dev/")),
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[cfg(not(target_os = "linux"))]
pub fn ports() -> Vec<Port> {
    serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| Port {
            name: p.port_name.clone(),
            path: p.port_name,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::pretty;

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
