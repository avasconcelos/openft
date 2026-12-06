//! Which USB socket each sound card is on, from `pactl list sources|sinks`
//! (PulseAudio, or PipeWire's pulse server). Without pactl the lists still
//! work, only without USB sockets.

use std::collections::HashMap;

/// Sound-server device name -> USB socket key ([`openft_core::usb::UsbPort::key`]).
/// Devices not on USB are left out.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn parse_list(text: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let mut name: Option<&str> = None;
    for line in text.lines() {
        let line = line.trim();
        if let Some(n) = line.strip_prefix("Name: ") {
            name = Some(n.trim());
        } else if let Some(v) = line.strip_prefix("device.bus_path = ") {
            let path = v.trim().trim_matches('"');
            if let (Some(n), Some(port)) = (name, openft_core::usb::parse(path)) {
                out.insert(n.to_string(), port.key());
            }
        }
    }
    out
}

/// The USB socket of every input (`output` false) or output, by device name.
#[cfg(target_os = "linux")]
pub fn usb_keys(output: bool) -> HashMap<String, String> {
    let what = if output { "sinks" } else { "sources" };
    std::process::Command::new("pactl")
        .args(["list", what])
        .env("LC_ALL", "C")
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| parse_list(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default()
}

#[cfg(not(target_os = "linux"))]
pub fn usb_keys(_output: bool) -> HashMap<String, String> {
    HashMap::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCES: &str = "Source #1\n\tName: alsa_input.usb-Jieli_Technology_USB_Composite_Device_4250315A3438320E-00.mono-fallback\n\tProperties:\n\t\talsa.card = \"2\"\n\t\tdevice.bus_path = \"pci-0000:00:14.0-usb-0:4:1.0\"\nSource #2\n\tName: alsa_input.pci-0000_00_1f.3.analog-stereo\n\tProperties:\n\t\tdevice.bus_path = \"pci-0000:00:1f.3\"\n";

    #[test]
    fn usb_sources_get_their_port_and_others_none() {
        let m = parse_list(SOURCES);
        assert_eq!(
            m.get("alsa_input.usb-Jieli_Technology_USB_Composite_Device_4250315A3438320E-00.mono-fallback")
                .map(String::as_str),
            Some("pci-0000:00:14.0-usb-0:4")
        );
        assert_eq!(m.len(), 1);
    }

    #[test]
    fn garbage_or_empty_text_is_an_empty_map() {
        assert!(parse_list("").is_empty());
        assert!(parse_list("pactl: command not found").is_empty());
    }
}
