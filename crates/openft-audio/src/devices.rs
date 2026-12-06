use cpal::traits::{DeviceTrait, HostTrait};

use crate::AudioError;

/// An audio input the user can pick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InputDevice {
    /// Stable identifier used to open the device, e.g. `pulseaudio:alsa_input.usb-…`.
    pub id: String,
    /// Human-readable name, e.g. `USB Composite Device Mono`.
    pub name: String,
    /// The USB socket it is on (see `openft_core::usb`), when known.
    pub usb_path: Option<String>,
    /// Monitors, mixers, plugin and duplicate devices: hidden by default.
    pub is_virtual: bool,
}

/// True for inputs no radio is ever plugged into: sound-server monitors, ALSA
/// plugins and duplicate views of the same card. `name` is the device id
/// with or without its `host:` prefix.
pub fn is_virtual(name: &str) -> bool {
    const HOSTS: [&str; 5] = ["pulseaudio:", "alsa:", "jack:", "pipewire:", "oss:"];
    const PLUGINS: [&str; 22] = [
        "dmix",
        "dsnoop",
        "surround",
        "iec958",
        "null",
        "default",
        "sysdefault",
        "front",
        "rear",
        "center_lfe",
        "side",
        "plughw",
        "pipewire",
        "pulse",
        "jack",
        "lavrate",
        "samplerate",
        "speexrate",
        "upmix",
        "vdownmix",
        "usbstream",
        "hdmi",
    ];
    let bare = HOSTS
        .iter()
        .find_map(|h| name.strip_prefix(h))
        .unwrap_or(name);
    bare.ends_with(".monitor") || PLUGINS.iter().any(|p| bare.starts_with(p))
}

/// The audio host to use: PulseAudio (also served by PipeWire) when running,
/// otherwise the platform default (ALSA, WASAPI, CoreAudio).
///
/// Made once and shared: each PulseAudio host opens its own connection to the
/// sound server and never closes it, so making one per call ran the server out
/// of connections ("too many client application connections") and the lists
/// fell back to raw ALSA cards.
pub(crate) fn host() -> &'static cpal::Host {
    static HOST: std::sync::OnceLock<cpal::Host> = std::sync::OnceLock::new();
    HOST.get_or_init(|| {
        #[cfg(target_os = "linux")]
        if let Some(id) = cpal::available_hosts()
            .into_iter()
            .find(|h| h.name().eq_ignore_ascii_case("pulseaudio"))
        {
            if let Ok(host) = cpal::host_from_id(id) {
                return host;
            }
        }
        cpal::default_host()
    })
}

fn all_devices(output: bool) -> Result<Vec<cpal::Device>, AudioError> {
    let h = host();
    let list = if output {
        h.output_devices().map(|d| d.collect())
    } else {
        h.input_devices().map(|d| d.collect())
    };
    list.map_err(|e| AudioError::Backend(e.to_string()))
}

/// Lists audio inputs, real ones first. Virtual inputs only when `include_virtual`.
pub fn list_inputs(include_virtual: bool) -> Result<Vec<InputDevice>, AudioError> {
    list(false, include_virtual)
}

/// Lists audio outputs (where transmit audio goes), real ones first.
pub fn list_outputs(include_virtual: bool) -> Result<Vec<InputDevice>, AudioError> {
    list(true, include_virtual)
}

fn list(output: bool, include_virtual: bool) -> Result<Vec<InputDevice>, AudioError> {
    let devices = all_devices(output)?.into_iter();
    let usb = crate::pactl::usb_keys(output);
    let mut list: Vec<InputDevice> = devices
        .filter_map(|d| {
            let id = d.id().ok()?.to_string();
            let name = d
                .description()
                .map(|x| x.to_string())
                .unwrap_or_else(|_| id.clone());
            let is_virtual = is_virtual(&id);
            let usb_path = id
                .strip_prefix("pulseaudio:")
                .and_then(|n| usb.get(n))
                .cloned();
            Some(InputDevice {
                id,
                name,
                usb_path,
                is_virtual,
            })
        })
        .filter(|d| include_virtual || !d.is_virtual)
        .collect();
    list.sort_by_key(|d| d.is_virtual);
    Ok(list)
}

/// Capture volume of an input, in percent: only for sound-server inputs
/// (the "pulseaudio:" ones); raw ALSA devices give None.
pub fn input_volume(id: &str) -> Option<u32> {
    crate::pactl::source_volume(id.strip_prefix("pulseaudio:")?)
}

/// Sets the capture volume of a sound-server input, in percent.
pub fn set_input_volume(id: &str, percent: u32) -> Result<(), String> {
    let name = id
        .strip_prefix("pulseaudio:")
        .ok_or("this input has no volume openft can set")?;
    crate::pactl::set_source_volume(name, percent)
}

/// Finds an input by exact id, or by a case-insensitive substring of its id or name.
pub(crate) fn find_device(query: &str) -> Result<cpal::Device, AudioError> {
    find(query, false)
}

/// Same as [`find_device`], for outputs.
pub(crate) fn find_output(query: &str) -> Result<cpal::Device, AudioError> {
    find(query, true)
}

fn find(query: &str, output: bool) -> Result<cpal::Device, AudioError> {
    let q = query.to_lowercase();
    let mut fallback = None;
    for d in all_devices(output)? {
        let id = d.id().map(|i| i.to_string()).unwrap_or_default();
        if id == query {
            return Ok(d);
        }
        let name = d.description().map(|x| x.to_string()).unwrap_or_default();
        if fallback.is_none()
            && !is_virtual(&id)
            && (id.to_lowercase().contains(&q) || name.to_lowercase().contains(&q))
        {
            fallback = Some(d);
        }
    }
    fallback.ok_or_else(|| AudioError::NotFound(query.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_hides_virtual() {
        for v in [
            "dmix:CARD=PCH",
            "surround51:CARD=PCH,DEV=0",
            "alsa:iec958:CARD=PCH,DEV=0",
            "pulseaudio:alsa_output.pci-0000_00_1f.3.analog-stereo.monitor",
            "alsa_output.pci-0000_00_1f.3.analog-stereo.monitor",
            "default",
            "alsa:sysdefault:CARD=PCH",
            "alsa:null",
            "alsa:plughw:CARD=PCH,DEV=0",
            "alsa:pipewire",
        ] {
            assert!(is_virtual(v), "{v} should be virtual");
        }
        for r in [
            "alsa_input.pci-0000_00_1f.3.analog-stereo",
            "pulseaudio:alsa_input.usb-Jieli_Technology_USB_Composite_Device_4250315A3438320E-00.mono-fallback",
            "alsa:hw:CARD=PCH,DEV=0",
        ] {
            assert!(!is_virtual(r), "{r} should be real");
        }
    }

    #[test]
    #[ignore = "needs a sound card"]
    fn list_real_inputs_not_empty() {
        let list = list_inputs(false).unwrap();
        assert!(!list.is_empty());
        assert!(list.iter().all(|d| !d.is_virtual));
    }
}
