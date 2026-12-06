//! Which USB socket each sound card is on, from `pactl list sources|sinks`
//! (PulseAudio, or PipeWire's pulse server). Without pactl the lists still
//! work, only without USB sockets.
//!
//! Also the capture volume of an input, the one pavucontrol shows: openft can
//! set it so the level is right where the sound enters the card.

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

/// The first volume in percent of `pactl get-source-volume` ("... / 62% / ...").
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn parse_volume(text: &str) -> Option<u32> {
    text.split('/')
        .map(str::trim)
        .find_map(|part| part.strip_suffix('%')?.trim().parse().ok())
}

/// Capture volume of a sound-server input, in percent; None without pactl.
#[cfg(target_os = "linux")]
pub fn source_volume(name: &str) -> Option<u32> {
    let out = std::process::Command::new("pactl")
        .args(["get-source-volume", name])
        .env("LC_ALL", "C")
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    parse_volume(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(not(target_os = "linux"))]
pub fn source_volume(_name: &str) -> Option<u32> {
    None
}

/// Sets the capture volume of a sound-server input, in percent (all channels).
#[cfg(target_os = "linux")]
pub fn set_source_volume(name: &str, percent: u32) -> Result<(), String> {
    let out = std::process::Command::new("pactl")
        .args(["set-source-volume", name, &format!("{}%", percent.min(150))])
        .env("LC_ALL", "C")
        .output()
        .map_err(|e| format!("pactl: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(not(target_os = "linux"))]
pub fn set_source_volume(_name: &str, _percent: u32) -> Result<(), String> {
    Err("the input volume can only be set with PulseAudio or PipeWire".into())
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

    #[test]
    fn reads_the_percent_of_any_channel_layout() {
        assert_eq!(
            parse_volume("Volume: mono: 65536 / 100% / 0,00 dB\n        balance 0,00\n"),
            Some(100)
        );
        assert_eq!(
            parse_volume("Volume: front-left: 40632 /  62% / -12.46 dB,   front-right: 40632 /  62% / -12.46 dB\n"),
            Some(62)
        );
        assert_eq!(parse_volume("Failure: No such entity"), None);
    }
}
